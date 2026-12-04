// Help with the links of a Markdown document: completing the path (or the heading anchor)
// being typed after '](' from the repository's tree, and finding the relative links and
// images that lead nowhere. Pure; src/ui/ shows the suggestions and the count.
//
// Both read the document as the renderer does (markdown.js): it is rendered once with link
// and image hooks that record every URL, so links in code are not links, reference links
// count where their definition is, and a heading's anchor is the very id the preview gives
// it (GitHub's slug, with -1, -2 for repeats).

import { renderMarkdown, decodeEntities, ID_PREFIX } from './markdown.js';
import { resolveRef, joinPath, dirname, basename } from './links.js';
import { isMarkdown } from './filetypes.js';

export const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;

// ---------------------------------------------------------------- reading the document

const MARK = 'meditor-ref-';
const cache = new Map(); // text -> analysis, the last few

/**
 * The document's links and images (`url` as written, unescaped; `line` 0-based), the
 * ids its anchors can name, and its headings with their anchors.
 * @returns {{links: {url: string, image: boolean, line: number}[], ids: Set<string>,
 *            headings: {slug: string, text: string, level: number, line: number}[]}}
 */
export function analyze(text) {
  const hit = cache.get(text);
  if (hit) return hit;
  const seen = [];
  const mark = (url, image) => `${MARK}${seen.push({ url, image }) - 1}`;
  const html = renderMarkdown(text, { resolveLink: (u) => mark(u, false), resolveImage: (u) => ({ src: mark(u, true) }) });

  const starts = [0]; // of the source's lines
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const blockLines = []; // the data-line values, sorted, to tell where a block ends
  const links = [];
  const ids = new Set();
  let line = 0;
  const at = []; // [html position, data-line] for headings below
  for (const m of html.matchAll(/\s(data-line|href|src|id|name)="([^"]*)"/g)) {
    const [, attr, raw] = m;
    if (attr === 'data-line') {
      line = +raw;
      blockLines.push(line);
      at.push([m.index, line]);
    } else if (attr === 'id' || attr === 'name') {
      const v = decodeEntities(raw);
      if (v.startsWith(ID_PREFIX)) ids.add(v.slice(ID_PREFIX.length));
    } else if (raw.startsWith(MARK)) {
      const r = seen[+raw.slice(MARK.length)];
      if (r) links.push({ url: r.url, image: r.image, line });
    } else if (!raw.startsWith('#')) {
      // raw HTML (<img src>, <a href>); the renderer's own '#' links are to its own ids
      links.push({ url: decodeEntities(raw), image: attr === 'src', line });
    }
  }
  // the line the URL is written on: in its block if it is there, else (a reference
  // definition, a footnote) where it first appears
  blockLines.sort((a, b) => a - b);
  /** The index of the last of the sorted `arr` that is <= x (0 if none is). */
  const last = (arr, x) => {
    let lo = 0;
    let hi = arr.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (arr[mid] <= x) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  const lineOf = (pos) => last(starts, pos);
  for (const l of links) {
    const i = last(blockLines, l.line);
    const next = blockLines[i] > l.line ? blockLines[i] : blockLines[i + 1];
    const from = starts[l.line] ?? 0;
    const to = next === undefined ? text.length : starts[next];
    let p = text.slice(from, to).indexOf(l.url);
    if (p >= 0) p += from;
    else p = text.indexOf(l.url);
    if (p >= 0) l.line = lineOf(p);
  }

  const headings = [];
  let k = 0;
  let near = 0;
  for (const m of html.matchAll(/<h([1-6])(?: data-line="(\d+)")? id="([^"]*)">([\s\S]*?)<\/h\1>/g)) {
    while (k < at.length && at[k][0] <= m.index) near = at[k++][1];
    const slug = decodeEntities(m[3]).slice(ID_PREFIX.length);
    const label = decodeEntities(m[4].replace(/^<a class="anchor"[^>]*>#<\/a>/, '').replace(/<[^>]*>/g, '')).trim();
    headings.push({ slug, text: label, level: +m[1], line: m[2] !== undefined ? +m[2] : near });
  }

  const out = { links, ids, headings };
  cache.set(text, out);
  if (cache.size > 3) cache.delete(cache.keys().next().value);
  return out;
}

/** The anchors (slugs) of the document's headings, in order, as the renderer makes them. */
export const headingAnchors = (text) => analyze(text).headings;

// ---------------------------------------------------------------- broken links

const safeDecode = (s) => {
  try { return decodeURIComponent(s); } catch { return s; }
};

/** An anchor names an id the document has (GitHub also finds one written in other case). */
const hasId = (ids, frag) => {
  const f = safeDecode(frag);
  return ids.has(f) || ids.has(f.toLowerCase());
};

/**
 * The relative links and images of the document at `docPath` that lead to no entry of the
 * tree, and the '#anchors' (to this same file) that name no heading or id in it. External
 * URLs, mailto: and the like, and links that leave the repository, are not checked; nor are
 * files when `entries` is null (the tree is not known, or not whole), or when the document
 * has no path (the scratchpad). `known`: paths that exist though the tree does not list
 * them yet (pasted images not committed). `labels`: the ids anchors name instead of the
 * headings' (the frame labels of a jimbeamer deck).
 * @returns {{url: string, line: number, image: boolean, why: 'file'|'anchor'}[]}
 */
export function brokenLinks(text, docPath, entries, { known = new Set(), labels = null } = {}) {
  const a = analyze(text);
  const { links } = a;
  // in a jimbeamer deck, the frames' labels are what anchors name ({#label}, label:)
  const ids = labels ? new Set(labels) : a.ids;
  const paths = entries ? new Set(entries.map((e) => e.path)) : null;
  const out = [];
  for (const l of links) {
    const r = resolveRef(l.url, { path: docPath || '' });
    if (r.kind === 'anchor') {
      const frag = l.url.slice(1);
      if (frag && !hasId(ids, frag)) out.push({ ...l, why: 'anchor' });
    } else if (r.kind === 'repo' && docPath) {
      if (r.path === docPath) {
        if (r.hash && !hasId(ids, r.hash)) out.push({ ...l, why: 'anchor' });
      } else if (paths && r.path && !paths.has(r.path) && !known.has(r.path)) {
        out.push({ ...l, why: 'file' });
      }
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

// ---------------------------------------------------------------- completion

/**
 * A path segment as a link writes it: what Markdown or a URL would read otherwise (a space,
 * '%', '#', '?', brackets and quotes) percent-encoded, so that resolveRef's decoding gives
 * the name back; other characters, accented letters among them, stay as they are, as
 * GitHub's own links do.
 */
export const encodeSegment = (s) => s.replace(/[\s%#?()<>[\]\\"'`^{}|]/g, (c) => encodeURIComponent(c)
  .replace(/[()'!*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`));

/**
 * Whether the caret at `caret` is in a link's destination being typed: after '](' (or
 * '](<'), after '[label]: ' at the start of a line (a reference definition), or in the
 * src/href of an HTML <img>, <a> or <source>. `start`..`end`: the part a suggestion
 * replaces (the destination up to the caret, and the rest of the path after it).
 * @returns {{start: number, end: number, value: string, image: boolean}|null}
 */
export function completionContext(text, caret) {
  const ls = text.lastIndexOf('\n', caret - 1) + 1;
  const before = text.slice(ls, caret);
  let value = null;
  let image = false;
  let m = before.match(/^ {0,3}\[(?!\^)(?:[^\]\\]|\\.)+\]:[ \t]*<?([^\s<>]*)$/);
  if (m) value = m[1];
  else if ((m = before.match(/<(img|a|source)\b[^<>]*\s(?:src|href)\s*=\s*["']([^"'<>]*)$/i))) {
    value = m[2];
    image = m[1].toLowerCase() !== 'a';
  } else if ((m = before.match(/\]\(<?([^\s()<>]*)$/))) {
    const close = m.index; // the ']'
    // not in a code span: an even number of backticks before it
    if ((before.slice(0, close).match(/`/g) || []).length % 2) return null;
    if (close > 0 && before[close - 1] === '\\') return null;
    // the '[' that opens the link text, and whether a '!' makes it an image
    let depth = 0;
    let open = -1;
    for (let i = close - 1; i >= 0; i--) {
      const c = before[i];
      if (before[i - 1] === '\\') continue;
      if (c === ']') depth++;
      else if (c === '[') {
        if (!depth) { open = i; break; }
        depth--;
      }
    }
    if (open < 0) return null;
    value = m[1];
    image = before[open - 1] === '!';
  }
  if (value === null) return null;
  const after = text.slice(caret).match(value.includes('#') ? /^[^\s()<>"']*/ : /^[^\s()<>"'#?]*/)[0];
  return { start: caret - value.length, end: caret + after.length, value, image };
}

/**
 * The repository paths that complete `prefix` (a relative URL being typed) in the document
 * directory `dir`: the entries of the directory it names, whose names start with (or else
 * contain) what follows its last '/', ignoring case. Directories come first (accepting one
 * goes on inside it), then, for an image, images; '../' is offered below the root. A dotted
 * name shows only when '.' is typed. `value` is the prefix completed, encoded as a link.
 * @returns {{label: string, value: string, dir: boolean, path: string}[]}
 */
export function candidates(prefix, dir, entries, { image = false, max = 100 } = {}) {
  const cut = prefix.lastIndexOf('/') + 1;
  const head = prefix.slice(0, cut);
  const name = safeDecode(prefix.slice(cut)).toLowerCase();
  const base = joinPath(dir, safeDecode(head));
  if (base === null) return [];
  const items = [];
  for (const e of entries || []) {
    if (dirname(e.path) !== base || e.path === base) continue;
    const n = basename(e.path);
    const ln = n.toLowerCase();
    const rank = ln.startsWith(name) ? 0 : ln.includes(name) ? 1 : -1;
    if (rank < 0 || (n.startsWith('.') && !name.startsWith('.'))) continue;
    const isDir = e.type === 'dir';
    const kind = isDir ? 0 : image ? (IMAGE_EXT.test(n) ? 1 : 2) : 1;
    items.push({ label: n + (isDir ? '/' : ''), value: head + encodeSegment(n) + (isDir ? '/' : ''), dir: isDir, path: e.path, kind, rank });
  }
  items.sort((a, b) => a.kind - b.kind || a.rank - b.rank || a.label.localeCompare(b.label, 'en', { sensitivity: 'base' }));
  if (base && (name === '' || '..'.startsWith(name))) {
    // 'docs/' and up is '', not 'docs/../'
    const up = /(^|\/)(?!\.\.?\/$)[^/]+\/$/.test(head) ? head.replace(/[^/]+\/$/, '') : `${head}../`;
    items.push({ label: '../', value: up, dir: true, path: dirname(base), kind: 0, rank: 0 });
  }
  return items.slice(0, max).map(({ label, value, dir: d, path }) => ({ label, value, dir: d, path }));
}

/**
 * The headings whose anchor (or text) matches `frag`, typed after '#', anchors that start
 * with it first. `value`: '#' and the anchor.
 * @returns {{label: string, value: string, slug: string, level: number}[]}
 */
export function anchorCandidates(frag, headings, max = 100) {
  const f = safeDecode(frag).toLowerCase();
  const out = [];
  for (const h of headings) {
    if (!h.slug) continue;
    const rank = h.slug.startsWith(f) ? 0 : h.slug.includes(f) || h.text.toLowerCase().includes(f) ? 1 : -1;
    if (rank >= 0) out.push({ label: h.text || h.slug, value: `#${encodeSegment(h.slug)}`, slug: h.slug, level: h.level, rank });
  }
  return out.sort((a, b) => a.rank - b.rank).slice(0, max).map(({ rank, ...h }) => h);
}

/**
 * What to suggest with the caret at `caret` in the Markdown `text` of the document at
 * `docPath` (null: the scratchpad, whose links lead nowhere in particular): paths from
 * `entries` (the tree; null if not known), or, after '#', the anchors of this document's
 * headings, or of another Markdown file's if `headingsOf(path)` knows them (null if not).
 * Items: {label, value (replaces start..end), dir?, detail?}. Null when nothing applies.
 */
export function suggest(text, caret, { docPath = null, entries = null, headingsOf = () => null, headings = null } = {}) {
  const ctx = completionContext(text, caret);
  if (!ctx) return null;
  const { value, image } = ctx;
  const hash = value.indexOf('#');
  let items;
  if (hash >= 0) {
    if (image) return null;
    const pathPart = value.slice(0, hash);
    let list = null;
    if (!pathPart) list = headings || headingAnchors(text);
    else {
      const r = resolveRef(pathPart, { path: docPath || '' });
      if (r.kind !== 'repo' || !docPath) return null;
      if (r.path === docPath) list = headings || headingAnchors(text);
      else if (isMarkdown(r.path)) list = headingsOf(r.path);
    }
    if (!list) return null;
    items = anchorCandidates(value.slice(hash + 1), list).map((h) => ({
      label: h.label, detail: `#${h.slug}`, value: pathPart + h.value, level: h.level,
    }));
  } else {
    if (!docPath && !entries) return null;
    // a URL (https://, mailto:) or a protocol-relative one is not a path
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:|^\/\//.test(value)) return null;
    items = candidates(value, dirname(docPath || ''), entries, { image });
  }
  // nothing to add to what is typed
  items = items.filter((it) => it.value !== value);
  if (!items.length) return null;
  return { start: ctx.start, end: ctx.end, image, items };
}
