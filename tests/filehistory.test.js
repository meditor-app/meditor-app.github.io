// A file's history (#131, item 3): the commits GitHub lists for a path, read (filehistory.js),
// and asked for (github.js fileCommits, commitFiles).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slimCommit, parseCommits, firstLine, historyEnd, historyRows, previousOf, endNote } from '../src/filehistory.js';
import { GitHub, GitHubError } from '../src/github.js';

const sha = (s) => s.padEnd(40, '0');
const item = (s, { msg = `commit ${s}`, login = 'octo', name = 'Octo Cat', date = '2026-11-01T10:00:00Z', parents = ['e'] } = {}) => ({
  sha: sha(s),
  commit: { message: msg, author: { name, date }, committer: { name: 'GitHub', date } },
  author: login ? { login } : null,
  html_url: `https://github.com/o/r/commit/${sha(s)}`,
  parents: parents.map((p) => ({ sha: sha(p) })),
});

test('a commit of the list: its message\'s first line, author, date, short sha, link and parents', () => {
  const c = slimCommit(item('a1', { msg: 'Fix the typo\n\nIt was in the title.\n' }));
  assert.deepEqual(c, {
    sha: sha('a1'), short: 'a100000', title: 'Fix the typo', more: true, author: 'octo',
    date: Date.parse('2026-11-01T10:00:00Z'), url: `https://github.com/o/r/commit/${sha('a1')}`, parents: [sha('e')],
  });
  // no GitHub account: the name in the commit; no message; no date
  const d = slimCommit({ sha: sha('b'), commit: { message: '', author: { name: 'Someone' } }, author: null, parents: [] });
  assert.equal(d.author, 'Someone');
  assert.equal(d.title, '(no message)');
  assert.equal(d.date, 0);
  assert.equal(d.url, null);
  assert.deepEqual(d.parents, []);
  // a link elsewhere than GitHub is not one
  assert.equal(slimCommit({ ...item('c'), html_url: 'javascript:alert(1)' }).url, null);
  // not a commit
  assert.equal(slimCommit({ sha: '../x' }), null);
  assert.equal(slimCommit(null), null);
  assert.deepEqual(parseCommits([item('a'), { sha: 'nope' }, null, item('b')]).map((x) => x.short), ['a000000', 'b000000']);
  assert.deepEqual(parseCommits({ message: 'Not Found' }), []);
  assert.equal(firstLine('  one  \r\ntwo'), 'one');
});

test('where the history ends: added, renamed (from), or GitHub does not say', () => {
  assert.deepEqual(historyEnd({ parents: ['p'], files: [{ filename: 'b.md', status: 'renamed', previous_filename: 'a.md' }] }, 'b.md'), { kind: 'renamed', from: 'a.md' });
  assert.deepEqual(historyEnd({ parents: ['p'], files: [{ filename: 'b.md', status: 'added' }] }, 'b.md'), { kind: 'added' });
  // the repository's first commit
  assert.deepEqual(historyEnd({ parents: [], files: [] }, 'b.md'), { kind: 'added' });
  // a large commit, its file list cut before this file; or only modified
  assert.deepEqual(historyEnd({ parents: ['p'], files: [{ filename: 'x', status: 'added' }] }, 'b.md'), { kind: 'unknown' });
  assert.deepEqual(historyEnd({ parents: ['p'], files: [{ filename: 'b.md', status: 'modified' }] }, 'b.md'), { kind: 'unknown' });
  assert.deepEqual(historyEnd(null, 'b.md'), { kind: 'unknown' });
});

test('the rows: across a rename, each with the name it had, a commit once; what each commit changed', () => {
  const newer = parseCommits([item('c3', { parents: ['c2'] }), item('c2', { parents: ['c1'] })]);
  const older = parseCommits([item('c1', { parents: ['c0'] }), item('c0', { parents: [] })]);
  const segs = [
    { path: 'b.md', commits: newer, end: { kind: 'renamed', from: 'a.md' } },
    { path: 'a.md', commits: [newer[1], ...older], end: { kind: 'added' } }, // (c2 listed again: dropped)
  ];
  const rows = historyRows(segs);
  assert.deepEqual(rows.map((r) => `${r.commit.short.slice(0, 2)}:${r.path}:${r.renamedFrom ?? ''}`), ['c3:b.md:', 'c2:b.md:a.md', 'c1:a.md:', 'c0:a.md:']);
  // a commit's previous version is the next row's; the oldest, which added the file, has none
  assert.equal(previousOf(rows, 0).row, rows[1]);
  assert.equal(previousOf(rows, 2).row, rows[3]);
  assert.equal(previousOf(rows, 3, { added: true }), null);
  assert.equal(previousOf(rows, 9), null);

  // only the newer name read so far: the rename's previous version is at its parent, under the old name
  const part = historyRows(segs.slice(0, 1));
  assert.deepEqual(previousOf(part, 1), { commit: sha('c1'), path: 'a.md' });
  // more pages to come: the last row's previous version is at its parent
  const first = historyRows([{ path: 'b.md', commits: newer.slice(0, 1), end: null }]);
  assert.deepEqual(previousOf(first, 0), { commit: sha('c2'), path: 'b.md' });
});

test('the line under the list says where the history ends', () => {
  assert.equal(endNote({ kind: 'added' }, 'a.md'), 'a.md was added in its oldest commit above.');
  assert.equal(endNote({ kind: 'renamed', from: 'old.md' }, 'a.md'), 'Before that, the file was old.md.');
  assert.match(endNote({ kind: 'unknown' }, 'a.md'), /not followed/);
  assert.equal(endNote({ kind: 'added' }, 'a.md', { more: true }), '');
  assert.equal(endNote(null, 'a.md'), '');
});

function fake(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push(url);
    const r = routes[`${init.method} ${url.replace('https://api.github.com', '')}`];
    if (!r) return { ok: false, status: 404, headers: new Map(), json: async () => ({ message: 'Not Found' }) };
    const { status = 200, body, headers = {} } = r;
    return { ok: status < 300, status, headers: new Map(Object.entries(headers)), json: async () => body };
  };
  f.calls = calls;
  return f;
}

test('github.js: a file\'s commits, a page at a time; the next page only ever the list\'s own', async () => {
  const next = 'https://api.github.com/repos/o/r/commits?path=docs%2Fa+b.md&sha=main&per_page=2&page=2';
  const f = fake({
    'GET /repos/o/r/commits?path=docs%2Fa%20b.md&sha=main&per_page=2': { body: [item('a'), item('b')], headers: { link: `<${next}>; rel="next", <x>; rel="last"` } },
    [`GET ${next.replace('https://api.github.com', '')}`]: { body: [item('c')] },
    'GET /repos/o/r/commits?path=x.md&sha=main&per_page=30': { body: [], headers: { link: '<https://evil.example/repos/o/r/commits?page=2>; rel="next"' } },
  });
  const gh = new GitHub('T', f);
  const p1 = await gh.fileCommits('o', 'r', 'docs/a b.md', 'main', { perPage: 2 });
  assert.equal(p1.list.length, 2);
  assert.equal(p1.next, next);
  const p2 = await gh.fileCommits('o', 'r', 'docs/a b.md', 'main', { next: p1.next });
  assert.deepEqual(p2, { list: [item('c')], next: null });
  // a next page elsewhere is not followed, nor asked for
  assert.equal((await gh.fileCommits('o', 'r', 'x.md', 'main')).next, null);
  await assert.rejects(gh.fileCommits('o', 'r', 'x.md', 'main', { next: 'https://evil.example/repos/o/r/commits?page=2' }), GitHubError);
  await assert.rejects(gh.fileCommits('o', 'r', 'x.md', 'main', { next: 'https://api.github.com/repos/o/other/commits?page=2' }), GitHubError);
  await assert.rejects(gh.fileCommits('o', 'r', '../x.md', 'main'), GitHubError);
  assert.equal(f.calls.length, 3);
});

test('github.js: a commit\'s parents and files; errors as GitHub says them', async () => {
  const f = fake({
    [`GET /repos/o/r/commits/${sha('a')}`]: {
      body: { sha: sha('a'), parents: [{ sha: sha('p') }], files: [{ filename: 'b.md', status: 'renamed', previous_filename: 'a.md', patch: '…' }] },
    },
    'GET /repos/o/r/commits?path=a.md&sha=main&per_page=30': { status: 403, body: { message: 'API rate limit exceeded for 1.2.3.4.' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' } },
  });
  const gh = new GitHub(null, f);
  assert.deepEqual(await gh.commitFiles('o', 'r', sha('a')), {
    sha: sha('a'), parents: [sha('p')], files: [{ filename: 'b.md', status: 'renamed', previous_filename: 'a.md' }],
  });
  await assert.rejects(gh.commitFiles('o', 'r', 'main'), GitHubError);
  await assert.rejects(gh.fileCommits('o', 'r', 'a.md', 'main'), (e) => e.status === 403 && /rate limit is used up/.test(e.message));
  await assert.rejects(gh.fileCommits('o', 'r', 'gone.md', 'main'), (e) => e.status === 404 && /sign in/.test(e.message));
});
