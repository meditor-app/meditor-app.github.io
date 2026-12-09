// Opening a location: the repository, its file list and the file are read first, and the
// editor takes them over together only once all of it has arrived. A failure part-way
// leaves the editor where it was, never showing one repository's files around another's
// text (#31).

import { MARKDOWN_EXT } from './github.js';
import { notTextKind } from './filetypes.js';

/** @typedef {import('./links.js').Location} Location */

export const sameRepo = (a, b) => !!(a && b && a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase());

const sameFile = (a, b) => !!(a && b && a.owner === b.owner && a.name === b.name && a.ref === b.ref && a.path === b.path);

/** Of Markdown `files`, the one to open first: a README, an index, one at the top, any. `rel`: a file's path where they are. */
function firstOf(files, rel = (e) => e.path) {
  return files.find((e) => /^readme\.(md|markdown)$/i.test(rel(e))) || files.find((e) => /^index\.(md|markdown)$/i.test(rel(e)))
    || files.find((e) => !rel(e).includes('/')) || files[0];
}

/**
 * The Markdown file a branch opens with: its README, else its index.md, else a top-level
 * file, else any. For a directory (`dir`, a github.com/…/tree/… link), one of its own, by the
 * same rule; the branch's only when it holds none (#129).
 */
export function defaultFile(entries, dir = '') {
  const md = entries.filter((e) => e.type === 'file' && MARKDOWN_EXT.test(e.path));
  const f = (dir && firstOf(md.filter((e) => e.path.startsWith(`${dir}/`)), (e) => e.path.slice(dir.length + 1))) || firstOf(md);
  return f ? f.path : undefined;
}

/**
 * The error loadLocation rejects with for a file that is not opened as text: `notText` is
 * 'binary', 'encoding' (not UTF-8) or 'large' (see filetypes.js), `loc` the file.
 */
export class NotTextError extends Error {
  constructor(loc, notText, size) {
    super(`${loc.path} is not opened as text (${notText})`);
    this.loc = loc;
    this.notText = notText;
    this.size = size;
  }
}

/**
 * Reads what the editor needs to show `want`, changing nothing. `cur` is what is open now
 * ({repo, tree, loc}); what of it still applies is reused. `step(label, fn)` runs each
 * request (the editor shows the label while it runs).
 *
 * Resolves to {repo, tree, loc, file, same, branches}: `loc` is `want` completed (the
 * default branch, the branch's README) and has no path for a branch without Markdown
 * files; `file` is what getFile gave (null for a file that does not exist yet); `same`
 * says `loc` is the file open already (`cur.loc`, or one `cur.isOpen(loc)` says is open in
 * another tab: it is not read again); `branches`, for a repository
 * other than the current one, is its branch list on the way (a promise that never rejects:
 * null if it failed). Rejects if the repository or the file cannot be read, and with a
 * NotTextError for a file that is not text or too large (known by its name, its size in the
 * list, `cur.notText(loc)` — what an earlier try found — or once read), so that it is not
 * opened either. A path that is a directory opens its README. An error reading the
 * repository itself has `repoUnread` set. With `want.elseDefault` (a branch switched to,
 * #129), a path the branch's complete file list lacks opens the branch's README instead, not
 * a new file: `missing` is then that path.
 */
export async function loadLocation(gh, cur, want, step = (label, fn) => fn()) {
  const newRepo = !sameRepo(want, cur.repo);
  const repo = newRepo ? await step(`opening ${want.owner}/${want.name}`, () => gh.repo(want.owner, want.name).catch((e) => {
    throw Object.assign(e, { repoUnread: true }); // (see restoredTabFailed)
  })) : cur.repo;
  // only needed for the branch selector: do not hold the file up for it
  const branches = newRepo ? gh.branches(repo.owner, repo.name).catch(() => null) : null;
  const ref = want.ref || repo.defaultBranch;
  let tree = !newRepo && cur.tree && cur.tree.ref === ref ? cur.tree : null;
  if (!tree) {
    try {
      tree = { ...(await step('reading the file list', () => gh.tree(repo.owner, repo.name, ref))), ref };
    } catch {
      tree = { truncated: false, entries: [], ref };
    }
  }
  const loc = { owner: repo.owner, name: repo.name, ref };
  const dir = want.path && tree.entries.some((e) => e.type === 'dir' && e.path === want.path);
  // (a file the branch does not have, when `want` says to open its own file then)
  const missing = !!(want.elseDefault && want.path && !dir && !tree.truncated && !tree.entries.some((e) => e.path === want.path));
  const path = dir || missing || !want.path ? defaultFile(tree.entries, dir ? want.path : '') : want.path;
  if (path) loc.path = path;
  // (open already: in front, or in another tab, `cur.isOpen`)
  const same = !!path && (sameFile(loc, cur.loc) || !!cur.isOpen?.(loc));
  let file;
  if (path && !same) {
    const entry = tree.entries.find((e) => e.type === 'file' && e.path === path);
    const kind = cur.notText?.(loc) || notTextKind(path, entry?.size);
    if (kind) throw new NotTextError(loc, kind, entry?.size);
    file = await step(`opening ${path}`, () => gh.getFile(repo.owner, repo.name, path, ref));
    if (file && file.text === null) {
      throw new NotTextError(loc, file.tooLarge ? 'large' : file.notUtf8 ? 'encoding' : 'binary', file.size);
    }
  }
  return { repo, tree, loc, file, same, branches, ...(missing ? { missing: want.path } : {}) };
}

/**
 * Whether a tab restored from an earlier visit is of a file that is gone (#129): loadLocation
 * resolved (`r`) with no such file where `want` asked for it (GitHub's 404, which getFile
 * makes a new file), and there is no draft of it here (`hasDraft`), which a new file begun on
 * an earlier visit would have. Such a tab is closed, as one restoredTabFailed says 'close' of.
 */
export function restoredTabMissing(r, want, hasDraft) {
  return !r.same && r.file === null && !!want.path && r.loc.path === want.path && !hasDraft;
}

/**
 * What becomes of a tab restored from an earlier visit when opening it failed with `e`
 * (#123): 'close' when GitHub said the file is not there (a 404 once the repository was
 * read); 'hidden' when the repository itself was not found, which is also GitHub's answer
 * for a private repository to someone signed out (or whose sign-in expired, or whose app
 * sign-in is not installed on it), so the tab is kept; null otherwise (kept too: a network
 * error, say).
 */
export function restoredTabFailed(e) {
  if (e?.status !== 404) return null;
  return e.repoUnread ? 'hidden' : 'close';
}

/**
 * A counter for answers that may arrive out of order: `begin()` returns a check that holds
 * only until `begin()` is called again, so a slow answer to an earlier request is dropped.
 */
export function latest() {
  let n = 0;
  return {
    begin() {
      const mine = ++n;
      return () => mine === n;
    },
  };
}
