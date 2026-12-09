// Pasting and dropping into the source: images, links onto text, formatted text as Markdown;
// and the pasted images, kept with the open document's draft until they are committed.

import { dirname, basename, joinPath } from '../links.js';
import { inCode, pasteLink, insertMarkdown } from '../edit.js';
import { shortcutText } from '../find.js';
import { proposeImagePath, imageMarkdown, referencedPaths } from '../images.js';
import { canFork } from './commit.js';
import { IS_MAC, state, toast, status } from './context.js';
import { report } from './errors.js';
import { isMdDoc, isDeckDoc, draftKey, src, sel } from './document.js';
import { applyEdit } from './editor.js';
import { idbDo } from './idb.js';
import { keepStorage } from './keepdrafts.js';
import { renderPreview } from './preview.js';

// ---------------------------------------------------------------- pasted images
//
// An image pasted or dropped into the source goes next to the document (see images.js): its
// link is inserted at once, the preview shows it from an object URL, and it is committed with
// the document, in the same commit. Until then it is kept with the draft, in IndexedDB (local
// storage holds strings, and too few of them for images), under the draft's key. Images whose
// link is gone by the time of the commit are left out, and forgotten.

export const imageId = (doc, path) => `${doc}\n${path}`;
export const imagesOf = (doc) => idbDo('readonly', (s) => s.index('doc').getAll(doc)).catch(() => []);
/** Forgets the images kept for the draft `doc` (only those at `paths`, if given). */
export const forgetImages = (doc, paths = null) => idbDo('readwrite', (s) => {
  const req = s.index('doc').openCursor(IDBKeyRange.only(doc));
  req.onsuccess = () => {
    const c = req.result;
    if (!c) return;
    if (!paths || paths.includes(c.value.path)) c.delete();
    c.continue();
  };
}).catch(() => {});

/** Lets go of the open document's pending images (they stay in IndexedDB). */
export function clearPending() {
  for (const p of state.pending.values()) URL.revokeObjectURL(p.url);
  state.pending = new Map();
}

export const pendingEntry = (blob, rel) => ({ blob, rel, url: URL.createObjectURL(blob) });

/** After opening a file: its images from an earlier visit, less those its text no longer links. */
export async function loadPending(loc, draftText) {
  const doc = draftKey(loc);
  const recs = await imagesOf(doc);
  if (!state.loc || draftKey(state.loc) !== doc || !recs.length) return;
  const used = new Set([...referencedPaths(src().value, loc.path), ...referencedPaths(draftText || '', loc.path)]);
  const gone = [];
  for (const r of recs) {
    if (!used.has(r.path)) gone.push(r.path);
    else if (!state.pending.has(r.path)) state.pending.set(r.path, pendingEntry(r.blob, r.rel));
  }
  if (gone.length) forgetImages(doc, gone);
  if (state.pending.size) renderPreview(true);
}

/** The pending images the text still links to, in the order they were pasted. */
export function imagesToCommit() {
  if (!state.loc || !state.pending.size) return [];
  const used = referencedPaths(src().value, state.loc.path);
  return [...state.pending].filter(([path]) => used.has(path)).map(([path, p]) => ({ path, ...p }));
}

// the paste that comes next is plain text (Ctrl+Shift+V, which the editor's keys see)
export const paste = { plainPaste: false };

/**
 * Pasting into a Markdown file: images are added to the repository with it; a URL over
 * selected text makes it a link; formatted text (a web page, Google Docs, Word: text/html)
 * becomes Markdown (htmlmd.js). Ctrl+Shift+V pastes the plain text, as does any paste into
 * code. Each goes in through applyEdit, so one Ctrl+Z takes it back out.
 */
export function onPaste(e) {
  if (!isMdDoc()) return; // a picture means nothing in code: the browser does what it does
  const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
  if (files.length) {
    e.preventDefault();
    addImages(files);
    return;
  }
  const plain = paste.plainPaste;
  paste.plainPaste = false;
  const data = e.clipboardData;
  if (plain || !data) return;
  const text = data.getData('text/plain');
  const s = sel();
  const asLink = text && pasteLink(s, text);
  if (asLink) {
    e.preventDefault();
    applyEdit(asLink);
    return;
  }
  const html = data.getData('text/html');
  if (!html || inCode(s.text, s.start)) return;
  const deck = isDeckDoc();
  if (htmlmd) {
    const md = htmlmd.markdownToPaste(html, text, { deck });
    if (md === null) return;
    e.preventDefault();
    pasteMarkdown(md, s);
    return;
  }
  // the first formatted paste: htmlmd.js is loaded first (a moment, from the app's cache), so
  // the browser's paste is held back and done here once it is in, as it would have been: as
  // Markdown, or as the plain text when the formatting adds nothing
  e.preventDefault();
  const ta = src();
  loadHtmlmd().then((m) => m.markdownToPaste(html, text, { deck }), (err) => {
    report(err, 'loading the paste converter', { notice: true });
    return null;
  }).then((md) => {
    if (src() !== ta) return; // (another document is in front by now: not into it)
    // where the caret is now (as a rule, where it was)
    const at = sel();
    if (md !== null) pasteMarkdown(md, at);
    else {
      const t = text.replace(/\r\n?/g, '\n'); // (as a textarea takes it)
      applyEdit({ text: at.text.slice(0, at.start) + t + at.text.slice(at.end), start: at.start + t.length, end: at.start + t.length });
    }
  });
}

let htmlmd = null; // htmlmd.js, once loaded
let htmlmdLoading = null;
function loadHtmlmd() {
  htmlmdLoading ??= import('../htmlmd.js').then((m) => (htmlmd = m), (e) => {
    htmlmdLoading = null;
    throw e;
  });
  return htmlmdLoading;
}

function pasteMarkdown(md, s) {
  applyEdit(insertMarkdown(s, md));
  status(shortcutText('Pasted as Markdown. Ctrl+Z, then Ctrl+Shift+V, pastes the plain text instead.', IS_MAC));
}

export function onDragOver(e) {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  e.preventDefault(); // or the browser opens the file in place of the editor
  e.dataTransfer.dropEffect = 'copy';
}

export function onDrop(e) {
  const all = [...(e.dataTransfer?.files || [])];
  if (!all.length) return;
  e.preventDefault();
  const files = all.filter((f) => f.type.startsWith('image/'));
  if (files.length && !isMdDoc()) toast('Images can be added to Markdown files only.');
  else if (files.length) addImages(files);
  else toast('Only images can be dropped into the text.');
}

function addImages(files) {
  const loc = state.loc;
  if (!loc) {
    toast('An image goes into a repository with the document that shows it: open a file from a repository first.');
    return;
  }
  if (state.repo && !state.repo.canPush) {
    toast(canFork()
      ? 'You cannot push to this repository: “fork and propose” will commit the image with the document in your fork.'
      : 'You cannot push to this repository, so the image cannot be committed with the document.');
  }
  const inTree = new Set((state.tree?.entries || []).map((e) => e.path.toLowerCase()));
  const taken = (p) => inTree.has(p.toLowerCase()) || [...state.pending.keys()].some((k) => k.toLowerCase() === p.toLowerCase());
  const doc = draftKey(loc);
  const rels = [];
  for (const f of files) {
    const { path, rel } = proposeImagePath(loc.path, f, taken);
    const blob = f.slice(0, f.size, f.type); // a Blob: IndexedDB need not keep the File's name
    state.pending.set(path, pendingEntry(blob, rel));
    rels.push(rel);
    idbDo('readwrite', (s) => s.put({ id: imageId(doc, path), doc, path, rel, blob, at: Date.now() }))
      .catch(() => status('This browser cannot keep the image for later (no IndexedDB): commit it before closing the page.', 'warn'));
  }
  keepStorage();
  const { text, start, end } = sel();
  const md = imageMarkdown(rels);
  applyEdit({ text: text.slice(0, start) + md + text.slice(end), start: start + md.length, end: start + md.length });
  renderPreview(true);
  status(`${rels.length === 1 ? rels[0] : `${rels.length} images`} will be committed with ${basename(loc.path)}.`);
}

/** A renamed document's images: re-keyed, and moved with it so that their links still hold. */
export async function movePending(from, to) {
  const recs = await imagesOf(draftKey(from));
  if (!recs.length) return;
  const doc = draftKey(to);
  const moved = recs.map((r) => {
    const path = joinPath(dirname(to.path), r.rel);
    return { ...r, doc, path, id: imageId(doc, path) };
  });
  await forgetImages(draftKey(from));
  await idbDo('readwrite', (s) => { for (const r of moved) s.put(r); }).catch(() => {});
  if (state.loc && draftKey(state.loc) === doc) {
    clearPending();
    for (const r of moved) state.pending.set(r.path, pendingEntry(r.blob, r.rel));
    renderPreview(true);
  }
}
