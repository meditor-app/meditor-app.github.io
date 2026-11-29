// Committing several drafts in one commit (#34): which drafts the commit dialog offers, and
// what goes into the commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHub, bytesToBase64 } from '../src/github.js';
import { proposeChange } from '../src/fork.js';
import {
  Drafts, listDrafts, draftBlocked, commitRows, commitMessage, baseProblem, commitList,
} from '../src/drafts.js';

const P = 'meditor:draft:o/r@main:';

function fake(routes) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    const key = `${init.method} ${url.replace('https://api.github.com', '')}`;
    const r = routes[key];
    if (!r) return { ok: false, status: 404, headers: new Map(), json: async () => ({ message: 'Not Found' }) };
    const { status = 200, body } = typeof r === 'function' ? r(init) : r;
    return { ok: status < 300, status, headers: new Map(), json: async () => body, text: async () => body };
  };
  f.calls = calls;
  f.by = (k) => calls.filter((c) => `${c.method} ${c.url.replace('https://api.github.com', '')}` === k);
  return f;
}
const decoded = (base64) => Buffer.from(base64, 'base64').toString('utf8');

// branch main at commit c0, tree t0: a.md (sa), docs/ (b.md: sb, c.md: sc)
function gitRoutes(owner = 'o', name = 'r', branch = 'main', extra = {}) {
  const R = `/repos/${owner}/${name}/git`;
  let blob = 0;
  return {
    [`GET ${R}/ref/heads/${branch}`]: { body: { object: { sha: 'c0' } } },
    [`GET ${R}/commits/c0`]: { body: { sha: 'c0', tree: { sha: 't0' } } },
    [`GET ${R}/trees/t0`]: { body: { tree: [{ path: 'a.md', type: 'blob', sha: 'sa' }, { path: 'docs', type: 'tree', sha: 'td' }] } },
    [`GET ${R}/trees/td`]: { body: { tree: [{ path: 'b.md', type: 'blob', sha: 'sb' }, { path: 'c.md', type: 'blob', sha: 'sc' }] } },
    [`POST ${R}/blobs`]: () => ({ status: 201, body: { sha: `b${++blob}` } }),
    [`POST ${R}/trees`]: { status: 201, body: { sha: 't1' } },
    [`POST ${R}/commits`]: { status: 201, body: { sha: 'c1', html_url: `https://github.com/${owner}/${name}/commit/c1` } },
    [`PATCH ${R}/refs/heads/${branch}`]: { body: { object: { sha: 'c1' } } },
    ...extra,
  };
}

test('the drafts of one repository and branch, by path; what only this tab has wins', () => {
  const stored = [
    [`${P}docs/b.md`, { text: 'B', sha: 'sb', at: 5 }],
    ['meditor:draft:o/r@dev:a.md', { text: 'other branch', sha: 'sa', at: 1 }],
    ['meditor:draft:o/r2@main:a.md', { text: 'other repository', sha: 'sa', at: 1 }],
    [`${P}a.md`, { text: 'A', sha: 'sa', at: 3 }],
    [`${P}new.md`, { text: 'N', sha: null, at: 4 }],
    [`${P}broken.md`, 42],
    ['meditor:scratch', 'scratch'],
  ];
  const memory = new Map([[`${P}docs/c.md`, { text: 'C', sha: 'sc', at: 9, older: { text: 'old', sha: 's0', at: 1 } }], [`${P}a.md`, { text: 'A2', sha: 'sa', at: 7 }]]);
  const l = listDrafts(P, stored, memory);
  assert.deepEqual(l.map((d) => [d.path, d.text, d.sha, d.held]), [
    ['a.md', 'A2', 'sa', false],
    ['docs/b.md', 'B', 'sb', false],
    ['docs/c.md', 'C', 'sc', true],
    ['new.md', 'N', null, false],
  ]);
});

test('a draft made on another version of the file than the branch has is not offered', () => {
  const tree = { entries: [{ path: 'a.md', type: 'file', sha: 'sa' }, { path: 'docs', type: 'dir' }, { path: 'docs/b.md', type: 'file', sha: 'sb2' }] };
  assert.equal(draftBlocked({ path: 'a.md', sha: 'sa' }, tree), null);
  assert.match(draftBlocked({ path: 'docs/b.md', sha: 'sb' }, tree), /changed on GitHub/);
  assert.match(draftBlocked({ path: 'gone.md', sha: 'sg' }, tree), /no longer on GitHub/);
  assert.equal(draftBlocked({ path: 'gone.md', sha: 'sg' }, { ...tree, truncated: true }), null, 'a truncated list cannot tell');
  assert.equal(draftBlocked({ path: 'new.md', sha: null }, tree), null, 'a new file');
  assert.match(draftBlocked({ path: 'a.md', sha: null }, tree), /on GitHub now/);
  assert.match(draftBlocked({ path: 'docs', sha: 'x' }, tree), /directory/);
  assert.match(draftBlocked({ path: 'a.md', sha: 'sa', held: true }, tree), /older draft/);
  assert.match(draftBlocked({ path: 'a.md', sha: undefined }, tree), /open it first/);
  assert.equal(draftBlocked({ path: 'docs/b.md', sha: 'sb' }, null), null, 'no file list: the commit checks');
});

test('the dialog offers the open file, checked, then the other drafts, not checked', () => {
  const others = listDrafts(P, [
    [`${P}a.md`, { text: 'stored A', sha: 'sa', at: 3 }],
    [`${P}docs/b.md`, { text: 'B', sha: 'old', at: 5 }],
    [`${P}new.md`, { text: 'N', sha: null, at: 4 }],
  ]);
  const tree = { entries: [{ path: 'a.md', type: 'file', sha: 'sa' }, { path: 'docs/b.md', type: 'file', sha: 'sb' }] };
  const open = { key: `${P}a.md`, path: 'a.md', text: 'typed A', sha: 'sa', isNew: false, dirty: true };
  const rows = commitRows(open, others, tree);
  assert.deepEqual(rows.map((r) => [r.path, r.text, r.sha, r.open, r.checked, r.isNew, !!r.blocked]), [
    ['a.md', 'typed A', 'sa', true, true, false, false], // the editor's text, not its draft
    ['docs/b.md', 'B', 'old', false, false, false, true],
    ['new.md', 'N', null, false, false, true, false],
  ]);
  // the open file as it is on GitHub: only the others
  assert.deepEqual(commitRows({ ...open, dirty: false }, others, tree).map((r) => r.path), ['docs/b.md', 'new.md']);
  // a new open file: expected not to exist
  const fresh = commitRows({ key: `${P}x.md`, path: 'x.md', text: '', sha: null, isNew: true, dirty: true }, [], null);
  assert.deepEqual([fresh[0].sha, fresh[0].isNew], [null, true]);
});

test('commit messages name the files, up to three', () => {
  assert.equal(commitMessage([{ path: 'docs/a.md', isNew: false }]), 'Update a.md');
  assert.equal(commitMessage([{ path: 'a.md', isNew: true }]), 'Create a.md');
  assert.equal(commitMessage([{ path: 'a.md', isNew: false }, { path: 'b.md', isNew: true }]), 'Update a.md and b.md');
  assert.equal(commitMessage(['a', 'b', 'c'].map((n) => ({ path: `${n}.md`, isNew: false }))), 'Update a.md, b.md and c.md');
  assert.equal(commitMessage(['a', 'b', 'c', 'd'].map((n) => ({ path: `${n}.md`, isNew: true }))), 'Create 4 files');
  assert.equal(commitMessage([]), '');
});

test('a file read from GitHub that no longer takes its draft is refused by name', () => {
  const ok = { text: 't', sha: 'sb', format: { eol: '\n', bom: false, utf8: true } };
  assert.equal(baseProblem({ path: 'b.md', sha: 'sb' }, ok), null);
  assert.equal(baseProblem({ path: 'n.md', sha: null }, null), null);
  const changed = baseProblem({ path: 'docs/b.md', sha: 'old' }, ok);
  assert.ok(changed.conflict);
  assert.match(changed.message, /^docs\/b\.md changed on GitHub/);
  assert.match(baseProblem({ path: 'b.md', sha: 'sb' }, null).message, /^b\.md is no longer on GitHub/);
  assert.match(baseProblem({ path: 'n.md', sha: null }, ok).message, /^n\.md already exists/);
  assert.equal(baseProblem({ path: 'b.md', sha: 'sb' }, { text: null, sha: 'sb', binary: true }).conflict, false);
});

test('several files, each in its own format, and their images go into one commit', async () => {
  const f = fake(gitRoutes());
  const files = [
    { path: 'a.md', text: 'A\nx\n', format: { eol: '\r\n', bom: false, utf8: true }, sha: 'sa' },
    { path: 'docs/b.md', text: 'B\n', format: { eol: '\n', bom: true, utf8: true }, sha: 'sb' },
    { path: 'docs/new.txt', text: 'new\n', format: { eol: '\n', bom: false, utf8: true }, sha: null },
  ];
  const changes = commitList(files, [{ path: 'docs/shot.png', blobBase64: bytesToBase64(Uint8Array.of(1, 2)) }]);
  assert.deepEqual(changes.map((c) => [c.path, c.expect]), [['a.md', 'sa'], ['docs/b.md', 'sb'], ['docs/new.txt', null], ['docs/shot.png', null]]);
  const c = await new GitHub('T', f).commitChanges('o', 'r', 'main', { message: 'Update a.md, b.md and new.txt', changes });
  const blobs = f.by('POST /repos/o/r/git/blobs').map((x) => x.body.content);
  assert.equal(decoded(blobs[0]), 'A\r\nx\r\n');
  assert.equal(decoded(blobs[1]), '﻿B\n');
  assert.equal(decoded(blobs[2]), 'new\n');
  assert.equal(f.by('POST /repos/o/r/git/commits').length, 1, 'one commit');
  assert.deepEqual(Object.keys(c.blobs), ['a.md', 'docs/b.md', 'docs/new.txt', 'docs/shot.png']);
  assert.deepEqual(f.by('POST /repos/o/r/git/trees')[0].body.tree.map((e) => e.path), ['a.md', 'docs/b.md', 'docs/new.txt', 'docs/shot.png']);
});

test('one file changed on GitHub meanwhile: nothing is committed, and the error names it', async () => {
  const f = fake(gitRoutes());
  const changes = commitList([
    { path: 'a.md', text: 'A', sha: 'sa' },
    { path: 'docs/c.md', text: 'C', sha: 'c-old' },
  ]);
  await assert.rejects(new GitHub('T', f).commitChanges('o', 'r', 'main', { message: 'm', changes }), (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.body.path, 'docs/c.md');
    assert.ok(e.body.conflict);
    assert.match(e.message, /^docs\/c\.md changed on GitHub/);
    return true;
  });
  assert.equal(f.by('POST /repos/o/r/git/blobs').length, 0);
  assert.equal(f.by('POST /repos/o/r/git/commits').length, 0);
});

test('two drafts with an image at the same path are refused before anything is sent', () => {
  assert.throws(() => commitList([{ path: 'a.md', text: '', sha: 'sa' }, { path: 'b.md', text: '', sha: 'sb' }],
    [{ path: 'image.png', blobBase64: 'AA==' }, { path: 'image.png', blobBase64: 'AQ==' }]), /image\.png/);
});

test('committed drafts of other files go, unless another tab has written a newer one since', () => {
  const m = new Map();
  const store = { get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); return true; }, del: (k) => m.delete(k) };
  const d = new Drafts(store, () => 100);
  d.openFile(`${P}a.md`, { base: 'A', sha: 'sa', isNew: false });
  m.set(`${P}b.md`, { text: 'B', sha: 'sb', at: 10 });
  m.set(`${P}c.md`, { text: 'C newer', sha: 'sc', at: 20 });
  d.committed(`${P}b.md`, 'B', 'sb2', 10);
  d.committed(`${P}c.md`, 'C', 'sc2', 15); // the dialog had the draft of 15; another tab wrote one at 20
  assert.equal(m.has(`${P}b.md`), false);
  assert.equal(m.get(`${P}c.md`).text, 'C newer');
  assert.equal(d.key, `${P}a.md`, 'the open document is left as it was');
  assert.equal(d.sha, 'sa');
});

test('fork and propose: the other files go into the same commit in the fork', async () => {
  const UPR = { owner: { login: 'me' }, name: 'docs', full_name: 'me/docs', default_branch: 'main', permissions: { push: false } };
  const FORK = { ...UPR, owner: { login: 'tester' }, full_name: 'tester/docs', fork: true, parent: UPR };
  const f = fake({
    ...gitRoutes('tester', 'docs', 'multi'),
    'GET /repos/me/docs/git/ref/heads/main': { body: { object: { sha: 'up1' } } },
    'GET /repos/tester/docs': { body: FORK },
    'GET /repos/tester/docs/git/ref/heads/main': { body: { object: { sha: 'old' } } },
    'POST /repos/tester/docs/git/refs': { status: 201, body: {} },
    'POST /repos/me/docs/pulls': { status: 201, body: { number: 3, html_url: 'https://github.com/me/docs/pull/3' } },
  });
  const r = await proposeChange(new GitHub('T', f), {
    upstream: { owner: 'me', name: 'docs', ref: 'main', path: 'a.md' }, login: 'tester', branch: 'multi',
    text: 'A\n', sha: 'sa', format: { eol: '\r\n', bom: false, utf8: true }, message: 'Update a.md and b.md', title: 'Update a.md and b.md', body: '',
    files: [{ path: 'docs/b.md', text: 'B\n', sha: 'sb', format: { eol: '\n', bom: true, utf8: true } }],
  }, { sleep: async () => {} });
  assert.equal(f.by('PUT /repos/tester/docs/contents/a.md').length, 0, 'no single-file commit');
  const blobs = f.by('POST /repos/tester/docs/git/blobs').map((x) => decoded(x.body.content));
  assert.deepEqual(blobs, ['A\r\n', '﻿B\n']);
  assert.deepEqual(r.blobs, { 'a.md': 'b1', 'docs/b.md': 'b2' });
  assert.equal(r.sha, 'b1');
  assert.equal(r.pull.number, 3);
});

test('fork and propose refuses another file that is not UTF-8 before forking', async () => {
  const f = fake({});
  await assert.rejects(proposeChange(new GitHub('T', f), {
    upstream: { owner: 'me', name: 'docs', ref: 'main', path: 'a.md' }, login: 'tester', branch: 'multi',
    text: 'A', sha: 'sa', message: 'm', title: 'm', body: '',
    files: [{ path: 'latin1.txt', text: 'x', sha: 's', format: { eol: '\n', bom: false, utf8: false } }],
  }), /latin1\.txt/);
  assert.equal(f.calls.length, 0);
});
