// A repository file's history: the commits of its branch that changed it, as GitHub lists them
// (GET /repos/o/r/commits?path=…&sha=<branch>), a page at a time, and where that list ends: the
// commit that added the file, or one that renamed it, after which the history goes on under
// its old name (GitHub's list stops there, as `git log` without --follow does). Pure: the
// requests are github.js's, the dialog is src/ui/filehistory.js's.

/** How many commits a page holds. */
export const PER_PAGE = 30;

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The first line of a commit message, trimmed. */
export const firstLine = (msg) => String(msg ?? '').split('\n', 1)[0].trim();

/**
 * A commit as the list gives it (an item of GET /commits), slimmed: {sha, short, title (its
 * message's first line), body (whether there is more), author (the GitHub login, else the
 * name in the commit), date (ms, authored), url (on GitHub), parents (shas)}. Null for
 * anything that is not a commit.
 */
export function slimCommit(c) {
  if (!c || typeof c.sha !== 'string' || !SHA.test(c.sha)) return null;
  const msg = String(c.commit?.message ?? '');
  const date = Date.parse(c.commit?.author?.date ?? c.commit?.committer?.date ?? '');
  return {
    sha: c.sha,
    short: c.sha.slice(0, 7),
    title: firstLine(msg) || '(no message)',
    more: msg.trim().includes('\n'),
    author: c.author?.login || c.commit?.author?.name || c.commit?.committer?.name || 'someone',
    date: Number.isFinite(date) ? date : 0,
    url: typeof c.html_url === 'string' && c.html_url.startsWith('https://github.com/') ? c.html_url : null,
    parents: Array.isArray(c.parents) ? c.parents.map((p) => p?.sha).filter((s) => typeof s === 'string' && SHA.test(s)) : [],
  };
}

/** The commits of a page of the list (anything else in it left out). */
export const parseCommits = (list) => (Array.isArray(list) ? list.map(slimCommit).filter(Boolean) : []);

/**
 * How the history of `path` ends at `detail` (GET /commits/<sha>, the oldest commit listed):
 * {kind: 'renamed', from} (it was moved from `from`: its history goes on under that name, from
 * the commit's parent), {kind: 'added'} (it begins here), or {kind: 'unknown'} (the commit's
 * list of files, which GitHub cuts at 300, does not say).
 */
export function historyEnd(detail, path) {
  const f = Array.isArray(detail?.files) ? detail.files.find((x) => x?.filename === path) : null;
  if (f?.status === 'renamed' && typeof f.previous_filename === 'string' && f.previous_filename && f.previous_filename !== path) {
    return { kind: 'renamed', from: f.previous_filename };
  }
  if (f?.status === 'added') return { kind: 'added' };
  // (no parent: the repository's first commit, which can only have added it)
  if (Array.isArray(detail?.parents) && !detail.parents.length) return { kind: 'added' };
  return { kind: 'unknown' };
}

/**
 * The dialog's rows: the history so far (`segments`, newest first, each {path, commits} — the
 * file under one name), a row per commit with the path it had then, a commit listed twice
 * (where one segment meets the next) once.
 * @returns {{sha: string, path: string, commit: object, renamedFrom: string|null}[]}
 */
export function historyRows(segments) {
  const rows = [];
  const seen = new Set();
  for (const seg of segments) {
    let last = null;
    for (const c of seg.commits) {
      if (seen.has(c.sha)) continue;
      seen.add(c.sha);
      rows.push((last = { sha: c.sha, path: seg.path, commit: c, renamedFrom: null }));
    }
    // the oldest commit under this name, which moved it here from an older one
    if (last && seg.end?.kind === 'renamed') last.renamedFrom = seg.end.from;
  }
  return rows;
}

/**
 * The version a row's commit changed: the row after it (the file as the next older commit
 * that changed it left it), or, when that is not listed (yet), the file at the commit's first
 * parent, under the name it had there. Null: none, the file begins with this commit (`added`:
 * the list is complete, and its oldest commit added the file).
 * @returns {{row: object}|{commit: string, path: string}|null}
 */
export function previousOf(rows, i, { added = false } = {}) {
  const r = rows[i];
  if (!r) return null;
  if (rows[i + 1]) return { row: rows[i + 1] };
  if (added && !r.renamedFrom) return null;
  const parent = r.commit.parents[0];
  return parent ? { commit: parent, path: r.renamedFrom || r.path } : null;
}

/** What the end of the list says, for the line under it. */
export function endNote(end, path, { more = false } = {}) {
  if (more) return '';
  if (!end) return '';
  if (end.kind === 'added') return `${path} was added in its oldest commit above.`;
  if (end.kind === 'renamed') return `Before that, the file was ${end.from}.`;
  return `GitHub lists no older commits of ${path}. If it was renamed, its history under the old name is not followed.`;
}
