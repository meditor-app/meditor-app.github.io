// Earlier versions of the drafts, and a bin for the discarded ones, so that a draft is not
// lost to a slip: a discard, a merge, another tab's text taken over this one's. Pure; src/ui/
// keeps both in IndexedDB (local storage, a few megabytes in all, holds only the drafts).
//
// A version is the stored draft as it was before a save replaced it, kept at most every five
// minutes while it is edited (and always before the text is replaced at once: a merge, a
// restore, another tab's draft taken), the last dozen per draft. They outlive the draft (it
// was committed, or discarded) by 30 days. A discarded draft goes into the bin, with its
// pasted images, for 30 days; a committed one does not (it is on GitHub).

import { isOwner, isRepoName, isSafePath, isSafeRef } from './github.js';

/** Where the drafts are kept in local storage (src/ui/context.js K.draft, K.scratch, K.localDraft). */
export const DRAFT_PREFIX = 'meditor:draft:';
export const SCRATCH_KEY = 'meditor:scratch';
/** (a file on this computer open in a tab of its own: + its id) */
export const LOCAL_DRAFT_PREFIX = 'meditor:file:';

/** Whether local storage key `k` holds a draft (the versions of one are kept while it is there). */
export const isDraftKey = (k) => k === SCRATCH_KEY || k.startsWith(DRAFT_PREFIX) || k.startsWith(LOCAL_DRAFT_PREFIX);

const DAY = 24 * 3600e3;
/** A draft being edited becomes a version at most this often. */
export const VERSION_EVERY = 5 * 60e3;
/** The versions kept per draft. */
export const KEEP_VERSIONS = 12;
/** How long the versions of a draft that is gone, and what is in the bin, are kept. */
export const KEEP_GONE = 30 * DAY;
/** The bin holds at most this many drafts (the oldest go first). */
export const MAX_BIN = 200;

/**
 * Whether the stored draft `prev` ({text, at}), which a save is about to replace, is kept as
 * a version: it differs from the latest version `last` ({text, at}, or null), and that is
 * VERSION_EVERY old (by `now`). So a burst of typing leaves a version every five minutes,
 * and the draft as it was left yesterday is kept when today's typing replaces it.
 */
export function shouldKeepVersion(last, prev, now) {
  if (!prev || typeof prev.text !== 'string') return false;
  if (last && last.text === prev.text) return false;
  return !last || !(now - last.at < VERSION_EVERY);
}

/** Newest first; of two at one time, the one stored later (the larger id). */
export const newestFirst = (a, b) => (b.at - a.at) || ((b.id ?? 0) - (a.id ?? 0));

/**
 * The versions ({id, key, at}) to delete: all but the newest KEEP_VERSIONS of each draft,
 * and those older than KEEP_GONE of a draft that is gone. `live`: the keys that have a draft
 * now (null: take every draft as live, and count only).
 */
export function pruneVersions(entries, live, now) {
  const byKey = new Map();
  for (const e of entries) {
    if (!byKey.has(e.key)) byKey.set(e.key, []);
    byKey.get(e.key).push(e);
  }
  const gone = [];
  for (const [key, list] of byKey) {
    list.sort(newestFirst);
    list.forEach((e, i) => {
      const old = live && !live.has(key) && !(now - e.at < KEEP_GONE);
      if (i >= KEEP_VERSIONS || old) gone.push(e.id);
    });
  }
  return gone;
}

/**
 * A file moved from the draft key `from` to `to`: its versions go with it, as its draft and
 * images do. `entries` are the versions of both keys (`to` may have some, of a file that was
 * at that path before); returns those to store again under `to` (`put`, same ids) and those
 * to delete (`del`) so that `to` keeps its newest KEEP_VERSIONS. The bin is left alone: what
 * was discarded at the old path is a record of that, and restoring it puts it back there.
 */
export function moveVersions(entries, from, to) {
  if (from === to) return { put: [], del: [] };
  const put = entries.filter((e) => e.key === from).map((e) => ({ ...e, key: to }));
  const after = [...entries.filter((e) => e.key === to), ...put];
  return { put, del: pruneVersions(after, null, 0) };
}

/** The bin's entries ({id, binned}) to delete: those in it for KEEP_GONE, and beyond MAX_BIN. */
export function pruneBin(entries, now) {
  const list = [...entries].sort((a, b) => (b.binned - a.binned) || (b.id - a.id));
  return list.filter((e, i) => i >= MAX_BIN || !(now - e.binned < KEEP_GONE)).map((e) => e.id);
}

/** When an entry of the bin goes: its time put there, plus KEEP_GONE. */
export const binExpires = (e) => e.binned + KEEP_GONE;

// The key a draft is kept under: `meditor:draft:owner/name@ref:path`. An owner and a name
// have neither '/' nor '@', and a ref no ':' (git's rules), so the key reads back one way;
// each part must also be one github.js would put in a URL.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A ref as git allows it (enough to show and to go to): no ':', space, '~^?*[', '..', '@{'. */
export function validRef(ref) {
  return isSafeRef(ref) && ref.length <= 255 && !CONTROL.test(ref)
    && !/[\s:~^?*[]|\.\.|@\{|^\.|\.$|\.lock$/.test(ref);
}

/** A path in a repository: relative, no empty, '.' or '..' part, no control characters. */
export function validPath(path) {
  return isSafePath(path) && path.length <= 1024 && !CONTROL.test(path);
}

/** The draft key `key` as {owner, name, ref, path}, or null when it is not one. */
export function parseDraftKey(key) {
  if (typeof key !== 'string' || !key.startsWith(DRAFT_PREFIX)) return null;
  const rest = key.slice(DRAFT_PREFIX.length);
  const slash = rest.indexOf('/');
  const at = rest.indexOf('@', slash + 1);
  if (slash < 0 || at < 0) return null;
  const colon = rest.indexOf(':', at + 1);
  if (colon < 0) return null;
  const loc = { owner: rest.slice(0, slash), name: rest.slice(slash + 1, at), ref: rest.slice(at + 1, colon), path: rest.slice(colon + 1) };
  if (!isOwner(loc.owner) || !isRepoName(loc.name) || !validRef(loc.ref) || !validPath(loc.path)) return null;
  return loc;
}

/** The key the draft of `loc` ({owner, name, ref, path}) is kept under. */
export const draftKeyOf = (loc) => `${DRAFT_PREFIX}${loc.owner}/${loc.name}@${loc.ref}:${loc.path}`;

/** A draft key (or the scratchpad's) as a person reads it: {path, where}, or null. */
export function describeKey(key) {
  if (key === SCRATCH_KEY) return { path: 'scratchpad', where: 'this browser', scratch: true };
  const loc = parseDraftKey(key);
  return loc && { path: loc.path, where: `${loc.owner}/${loc.name} @ ${loc.ref}`, loc };
}

/** "1,234 characters · 40 lines" */
export function textSize(text) {
  const lines = text === '' ? 0 : text.split('\n').length;
  return `${text.length.toLocaleString('en')} character${text.length === 1 ? '' : 's'} · ${lines.toLocaleString('en')} line${lines === 1 ? '' : 's'}`;
}
