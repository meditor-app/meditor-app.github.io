// Drafts carried from one browser to another, or kept aside: one JSON file with every draft,
// the scratchpad and the pasted images (base64), and never anything of the sign-in. Pure:
// src/ui/draftexport.js gathers what is stored, downloads the file, and applies what an import decides.
//
// A file to import is untrusted input: it is read strictly (its size, every value's shape,
// keys that must be draft keys meditor itself would write, nothing that could reach an
// object's prototype), and rebuilt from the fields checked, so nothing else of it is kept.
// An import never overwrites a different draft unasked: such a draft is left as it is, or,
// if the user chooses so, replaced and put into the bin.

import { parseDraftKey, validPath, SCRATCH_KEY } from './history.js';

export const FORMAT = 'meditor-drafts';
export const VERSION = 1;
/** The largest file read (its text, in characters). */
export const MAX_FILE = 64 * 1024 * 1024;
export const MAX_DRAFTS = 2000;
/** The longest text of a draft (meditor edits files up to 2 MB of UTF-8). */
export const MAX_TEXT = 4 * 1024 * 1024;
export const MAX_IMAGES = 1000;
/** The largest pasted image, in bytes (as base64 it is a third longer). */
export const MAX_IMAGE = 20 * 1024 * 1024;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/avif', 'image/bmp'];

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** The name of an export made at `now`: meditor-drafts-2026-12-03.json (the local date). */
export function exportName(now) {
  const d = new Date(now);
  const p = (n) => String(n).padStart(2, '0');
  return `meditor-drafts-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`;
}

/**
 * The file to export: `drafts` ({key, text, sha, at}, as stored), `scratch` ({text, at} or
 * null) and `images` ({doc, path, rel, type, base64, at}), those of drafts exported only.
 */
export function exportData({ drafts, scratch = null, images = [] }, now) {
  const out = [];
  for (const d of drafts) {
    const loc = parseDraftKey(d.key);
    if (!loc || typeof d.text !== 'string') continue;
    const e = { key: d.key, repo: `${loc.owner}/${loc.name}`, ref: loc.ref, path: loc.path, text: d.text };
    if (d.sha !== undefined) e.sha = d.sha; // (a draft from before drafts named their version has none)
    e.at = Number.isFinite(d.at) ? d.at : 0;
    out.push(e);
  }
  const keys = new Set(out.map((d) => d.key));
  return {
    format: FORMAT,
    version: VERSION,
    exported: new Date(now).toISOString(),
    drafts: out,
    scratch: scratch && typeof scratch.text === 'string' ? { text: scratch.text, at: Number.isFinite(scratch.at) ? scratch.at : 0 } : null,
    images: images.filter((i) => keys.has(i.doc)).map(({ doc, path, rel, type, base64, at }) => ({ doc, path, rel, type, base64, at: Number.isFinite(at) ? at : 0 })),
  };
}

class Invalid extends Error {}
const fail = (msg) => { throw new Invalid(msg); };

/** `v` is a plain object with only the keys `allowed` (all of `required`). */
function record(v, what, allowed, required = allowed) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) fail(`${what} is not an object.`);
  for (const k of Object.keys(v)) {
    if (BAD_KEYS.has(k)) fail(`${what} has a key "${k}".`);
    if (!allowed.includes(k)) fail(`${what} has an unknown field "${k}".`);
  }
  for (const k of required) if (!Object.hasOwn(v, k)) fail(`${what} has no "${k}".`);
  return v;
}

const time = (v, what) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fail(`${what} has no valid time.`));
const text = (v, what) => (typeof v === 'string' && v.length <= MAX_TEXT ? v : fail(`${what} has no text, or one too long.`));

/**
 * Reads a file of drafts (its text). Returns {data} — {drafts: [{key, text, sha?, at}],
 * scratch: {text, at}|null, images: [{doc, path, rel, type, base64, at}]} — or {error}, a
 * sentence saying what is wrong with it.
 */
export function parseImport(raw) {
  try {
    if (typeof raw !== 'string') fail('This is not a text file.');
    if (raw.length > MAX_FILE) fail('The file is too large to be meditor’s drafts.');
    let v;
    try { v = JSON.parse(raw); } catch { fail('This is not a file of meditor’s drafts (it is not JSON).'); }
    if (!v || typeof v !== 'object' || v.format !== FORMAT) fail('This is not a file of meditor’s drafts.');
    record(v, 'The file', ['format', 'version', 'exported', 'drafts', 'scratch', 'images'], ['format', 'version', 'drafts']);
    if (v.version !== VERSION) fail(`The file is of version ${JSON.stringify(v.version)} of meditor’s drafts, which this meditor does not read.`);
    if (v.exported !== undefined && typeof v.exported !== 'string') fail('The file’s date is not valid.');
    if (!Array.isArray(v.drafts) || v.drafts.length > MAX_DRAFTS) fail('The file’s drafts are not a list, or too many.');

    const drafts = [];
    const keys = new Set();
    v.drafts.forEach((d, i) => {
      const what = `Draft ${i + 1}`;
      record(d, what, ['key', 'repo', 'ref', 'path', 'text', 'sha', 'at'], ['key', 'text', 'at']);
      const loc = parseDraftKey(d.key);
      if (!loc) fail(`${what} has no valid key.`);
      const where = `${what} (${loc.path})`;
      if (d.repo !== undefined && d.repo !== `${loc.owner}/${loc.name}`) fail(`${where}: its repository does not match its key.`);
      if (d.ref !== undefined && d.ref !== loc.ref) fail(`${where}: its branch does not match its key.`);
      if (d.path !== undefined && d.path !== loc.path) fail(`${where}: its path does not match its key.`);
      if (keys.has(d.key)) fail(`${where} is in the file twice.`);
      keys.add(d.key);
      const out = { key: d.key, text: text(d.text, where), at: time(d.at, where) };
      if (d.sha !== undefined) {
        if (d.sha !== null && !(typeof d.sha === 'string' && SHA.test(d.sha))) fail(`${where} names no valid version of its file.`);
        out.sha = d.sha;
      }
      drafts.push(out);
    });

    let scratch = null;
    if (v.scratch !== undefined && v.scratch !== null) {
      record(v.scratch, 'The scratchpad', ['text', 'at']);
      scratch = { text: text(v.scratch.text, 'The scratchpad'), at: time(v.scratch.at, 'The scratchpad') };
    }

    const images = [];
    const ids = new Set();
    if (v.images !== undefined) {
      if (!Array.isArray(v.images) || v.images.length > MAX_IMAGES) fail('The file’s images are not a list, or too many.');
      v.images.forEach((m, i) => {
        const what = `Image ${i + 1}`;
        record(m, what, ['doc', 'path', 'rel', 'type', 'base64', 'at']);
        if (!keys.has(m.doc)) fail(`${what} belongs to no draft of the file.`);
        if (!validPath(m.path)) fail(`${what} has no valid path.`);
        if (typeof m.rel !== 'string' || !m.rel || m.rel.length > 1024 || CONTROL.test(m.rel)) fail(`${what} has no valid link.`);
        if (!IMAGE_TYPES.includes(m.type)) fail(`${what} is not an image meditor takes.`);
        if (typeof m.base64 !== 'string' || m.base64.length % 4 || m.base64.length > Math.ceil(MAX_IMAGE / 3) * 4 || !BASE64.test(m.base64)) {
          fail(`${what} (${m.path}) is not valid base64, or too large.`);
        }
        const id = `${m.doc}\n${m.path}`;
        if (ids.has(id)) fail(`${what} (${m.path}) is in the file twice.`);
        ids.add(id);
        images.push({ doc: m.doc, path: m.path, rel: m.rel, type: m.type, base64: m.base64, at: time(m.at, what) });
      });
    }
    return { data: { drafts, scratch, images } };
  } catch (e) {
    if (e instanceof Invalid) return { error: e.message };
    throw e;
  }
}

/**
 * What importing `data` (parseImport's) would do, beside what this browser has (`local`:
 * {drafts: Map key -> {text}, scratch: {text}|null, images: Set of `${doc}\n${path}`}): a row
 * per draft (and the scratchpad), with `status` 'new', 'same' (identical: nothing to do) or
 * 'differs' (from the draft here), `take` (imported unless the user changes it: new ones
 * are, differing ones are not), and the images that would come with it (those not here).
 */
export function planImport(data, local) {
  const rows = [];
  const status = (mine, theirs) => (!mine ? 'new' : mine.text === theirs.text ? 'same' : 'differs');
  for (const d of data.drafts) {
    const mine = local.drafts.get(d.key) || null;
    const loc = parseDraftKey(d.key);
    const images = data.images.filter((i) => i.doc === d.key && !local.images.has(`${i.doc}\n${i.path}`));
    const s = status(mine, d);
    rows.push({ key: d.key, path: loc.path, where: `${loc.owner}/${loc.name} @ ${loc.ref}`, status: s, take: s === 'new', incoming: d, mine, images });
  }
  rows.sort((a, b) => (a.where < b.where ? -1 : a.where > b.where ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (data.scratch) {
    const mine = local.scratch || null;
    const s = status(mine, data.scratch);
    rows.unshift({ key: SCRATCH_KEY, path: 'scratchpad', where: '', status: s, take: s === 'new', incoming: data.scratch, mine, images: [] });
  }
  return rows;
}

/** "3 new, 1 identical, 2 differ from yours" */
export function planSummary(rows) {
  const n = (s) => rows.filter((r) => r.status === s).length;
  const parts = [];
  if (n('new')) parts.push(`${n('new')} new`);
  if (n('same')) parts.push(`${n('same')} identical to yours`);
  if (n('differs')) parts.push(`${n('differs')} different from yours`);
  return parts.join(', ') || 'nothing';
}

/**
 * What an import does, for the rows `rows` (planImport's, `take` as the user left it), at
 * `now`: the values to store (`put`: {key, value}; a draft takes the time of the import, so
 * that a tab with it open offers it, as one another tab saved), the drafts here that go into
 * the bin first (`bin`: {key, draft}), and the images to add (`images`). Identical drafts
 * still bring their images that are not here.
 */
export function applyImport(rows, now) {
  const put = [];
  const bin = [];
  const images = [];
  for (const r of rows) {
    if (r.status === 'same') {
      images.push(...r.images);
      continue;
    }
    if (!r.take) continue;
    const d = r.incoming;
    put.push({ key: r.key, value: r.key === SCRATCH_KEY ? { text: d.text, at: now } : { text: d.text, ...(d.sha !== undefined && { sha: d.sha }), at: now } });
    if (r.status === 'differs') bin.push({ key: r.key, draft: r.mine });
    images.push(...r.images);
  }
  return { put, bin, images };
}
