// Where the editor is: the page's fragment names a file in a repository, so a link to
// the page opens that file, and the back button walks between files.
//
//   #repo=owner/name&ref=branch&path=docs/intro.md
//   #repo=owner/name&path=docs/intro.md&line=12     (the caret on line 12, as it opens)
//   #repo=owner/name&path=docs/intro.md&anchor=setup (the rendered page at its heading)
//
// Plus resolving the links and images inside a document against the file's location.

import { isOwner, isRepoName, isSafePath, isSafeRef } from './github.js';

/** @typedef {{owner: string, name: string, ref?: string, path?: string, line?: number, anchor?: string}} Location */

/**
 * The location a fragment names, or null. A link (also one inside a document) can carry
 * any fragment, and its parts end up in API URLs: a path is normalised ('docs/../a.md' is
 * 'a.md'), and one that climbs out of the repository, or a name or branch that could,
 * makes the whole location void rather than open something other than what is shown.
 */
export function parseFragment(hash) {
  const p = new URLSearchParams(String(hash).replace(/^#/, ''));
  const repo = p.get('repo');
  const m = repo && repo.match(/^([^/]+)\/([^/]+)$/);
  if (!m || !isOwner(m[1]) || !isRepoName(m[2])) return null;
  const loc = { owner: m[1], name: m[2] };
  const ref = p.get('ref');
  if (ref) {
    if (!isSafeRef(ref)) return null;
    loc.ref = ref;
  }
  if (p.get('path')) {
    const path = joinPath('', p.get('path'));
    if (path === null) return null;
    if (path) loc.path = path;
  }
  // a line of the file (1-based), where the caret goes; anything else is no line
  const line = p.get('line');
  if (loc.path && line && /^[1-9]\d{0,6}$/.test(line)) loc.line = Number(line);
  // an anchor in the rendered page (a link's #fragment), which it scrolls to
  const anchor = p.get('anchor');
  if (loc.path && anchor && anchor.length <= 512) loc.anchor = anchor;
  return loc;
}

export function formatFragment(loc) {
  if (!loc) return '';
  // URLSearchParams would turn every '/' into %2F; keep paths readable.
  const q = (s) => encodeURIComponent(s).replace(/%2F/g, '/');
  let s = `#repo=${q(loc.owner)}/${q(loc.name)}`;
  if (loc.ref) s += `&ref=${q(loc.ref)}`;
  if (loc.path) s += `&path=${q(loc.path)}`;
  if (loc.path && loc.line > 0) s += `&line=${loc.line}`;
  if (loc.path && loc.anchor) s += `&anchor=${encodeURIComponent(loc.anchor)}`;
  return s;
}

/**
 * A github.com URL (or "owner/name") as a location. The part after blob/ or tree/ is the
 * branch and the path run together, and branch names may contain '/', so it comes back
 * as `rest` for the caller to split once it knows the repository's branches. A full ref
 * name ('refs/heads/main/a.md', as GitHub's Raw button gives) is shortened to the name.
 * @returns {{owner: string, name: string, rest?: string}|null}
 */
export function parseGitHubUrl(input) {
  const s = String(input).trim();
  let m = s.match(/^([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/);
  if (m && !s.includes(':')) return isOwner(m[1]) && isRepoName(m[2]) ? { owner: m[1], name: m[2] } : null;
  m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:blob|tree|edit)\/([^?#]+))?\/?(?:[?#].*)?$/);
  if (!m) m = s.match(/^(?:https?:\/\/)?raw\.githubusercontent\.com\/([\w.-]+)\/([\w.-]+)\/([^?#]+)/);
  if (!m || !isOwner(m[1]) || !isRepoName(m[2])) return null;
  const out = { owner: m[1], name: m[2] };
  if (m[3]) {
    let rest;
    try { rest = decodeURIComponent(m[3]).replace(/\/+$/, '').replace(/^refs\/(?:heads|tags)\//, ''); } catch { return null; }
    // the branch and the path, so both are safe if every segment is
    if (rest && !isSafePath(rest)) return null;
    if (rest) out.rest = rest;
  }
  return out;
}

/** Splits "branch/with/slashes/path/to/file.md" using the known branch names. */
export function splitRefPath(rest, branches) {
  const byLength = [...branches].sort((a, b) => b.length - a.length);
  for (const b of byLength) {
    if (rest === b) return { ref: b, path: '' };
    if (rest.startsWith(b + '/')) return { ref: b, path: rest.slice(b.length + 1) };
  }
  const i = rest.indexOf('/');
  return i < 0 ? { ref: rest, path: '' } : { ref: rest.slice(0, i), path: rest.slice(i + 1) };
}

export const dirname = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
export const basename = (path) => path.slice(path.lastIndexOf('/') + 1);

/**
 * `rel` (a relative URL path) resolved against the directory `dir`, or null if it leaves
 * the repository. Every path that reaches the API comes through here or parseFragment, so
 * it also refuses what github.js would: a backslash, or a segment that is '.' or '..' only
 * once percent-decoded (which a later decoding could turn into a climb).
 */
export function joinPath(dir, rel) {
  const parts = [];
  for (const seg of [...(rel.startsWith('/') ? [] : dir.split('/')), ...rel.split('/')]) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (!isSafePath(seg)) return null;
    else parts.push(seg);
  }
  return parts.join('/');
}

/**
 * The path a file at `from` is renamed or moved to, as typed (from the repository's root):
 * one ending in '/' is a directory, which the file moves into under its own name (#129).
 * '' for nothing typed; null for a path that leaves the repository (see joinPath).
 */
export function movePath(from, typed) {
  const t = String(typed).trim();
  return joinPath('', /\/$/.test(t) ? t + basename(from) : t);
}

const isAbsolute = (url) => /^[a-zA-Z][a-zA-Z0-9+.-]*:|^\/\//.test(url);

/**
 * How a URL inside the document at `loc` should be followed. A relative URL that leaves
 * the repository (or that joinPath refuses) is 'outside': its `url` is then where it
 * leads on github.com, as it would from the file's page there ('../../issues' from the
 * README is the repository's issues), never an address relative to the editor's page.
 * @returns {{kind: 'external'|'anchor'|'repo'|'outside', url: string, path?: string, hash?: string}}
 */
export function resolveRef(url, loc) {
  if (!url || isAbsolute(url)) return { kind: 'external', url };
  if (url.startsWith('#')) return { kind: 'anchor', url };
  const [, pathPart, query = '', hash = ''] = url.match(/^([^?#]*)(\?[^#]*)?(#.*)?$/);
  let path;
  try { path = joinPath(dirname(loc.path || ''), decodeURIComponent(pathPart)); } catch { path = null; }
  if (path === null) return { kind: 'outside', url: onGitHub(url, loc) };
  return { kind: 'repo', url, path, hash: hash.slice(1), query };
}

function onGitHub(url, loc) {
  const repo = `https://github.com/${encodeURIComponent(loc.owner || '')}/${encodeURIComponent(loc.name || '')}`;
  if (!loc.owner || !loc.name || !loc.ref) return repo;
  try {
    const u = new URL(url, githubUrl(loc, loc.path || ''));
    // a backslash may make it read as '//host'; it stays on github.com
    return u.origin === 'https://github.com' ? u.href : repo;
  } catch {
    return repo;
  }
}

/** The address of a file of the repository on github.com. */
export function githubUrl(loc, path, kind = 'blob') {
  const p = path.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${loc.owner}/${loc.name}/${kind}/${encodeURIComponent(loc.ref).replace(/%2F/g, '/')}/${p}`;
}

export function rawUrl(loc, path) {
  const p = path.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${loc.owner}/${loc.name}/${encodeURIComponent(loc.ref).replace(/%2F/g, '/')}/${p}`;
}

/**
 * A srcset (`a.png, b.png 2x`) with each candidate's URL put through `f`; null if `f` gives
 * null for one. Read as HTML reads it: a URL is everything up to a space (a data: URL has
 * commas), a comma right after it ends the candidate, and so does one after its descriptors.
 */
export function mapSrcset(srcset, f) {
  const out = [];
  const s = String(srcset);
  let i = 0;
  for (;;) {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
    if (i >= s.length) break;
    const from = i;
    while (i < s.length && !/\s/.test(s[i])) i++;
    let url = s.slice(from, i);
    let desc = '';
    if (/,$/.test(url)) url = url.replace(/,+$/, '');
    else {
      const d = i;
      let depth = 0;
      while (i < s.length && (s[i] !== ',' || depth > 0)) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') depth--;
        i++;
      }
      desc = s.slice(d, i).trim();
    }
    const u = f(url);
    if (u == null) return null;
    out.push(desc ? `${u} ${desc}` : u);
  }
  return out.join(', ');
}

// ---------------------------------------------------------------- recent files

const recentKey = (l) => `${l.owner}/${l.name}@${l.ref}:${l.path}`.toLowerCase();

/** The recent-files list with `loc` (opened at time `at`) moved to the front. */
export function addRecent(list, loc, at, max = 20) {
  const k = recentKey(loc);
  const entry = { owner: loc.owner, name: loc.name, ref: loc.ref, path: loc.path, at };
  return [entry, ...(Array.isArray(list) ? list : []).filter((r) => r && r.path && recentKey(r) !== k)].slice(0, max);
}

export function removeRecent(list, loc) {
  const k = recentKey(loc);
  return list.filter((r) => recentKey(r) !== k);
}

/** The recent-files list after the file at `loc` was renamed to `path` (it keeps its place). */
export function renameRecent(list, loc, path) {
  const k = recentKey(loc);
  const to = recentKey({ ...loc, path });
  // a file already listed under the new name gives way to the renamed one
  return list.filter((r) => recentKey(r) !== to || to === k).map((r) => (recentKey(r) === k ? { ...r, path } : r));
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", or a date. */
export function ago(at, now) {
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'yesterday';
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} days ago`;
  return new Date(at).toISOString().slice(0, 10);
}
