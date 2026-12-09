// #31: opening a location reads everything before the editor takes any of it over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadLocation, latest, defaultFile, sameRepo, NotTextError, restoredTabFailed, restoredTabMissing } from '../src/nav.js';
import { GitHub } from '../src/github.js';

const R1 = { owner: 'o1', name: 'r1', defaultBranch: 'main', canPush: true };
const R2 = { owner: 'o2', name: 'r2', defaultBranch: 'main', canPush: false };

/** A fake GitHub: `files` maps 'owner/name@ref:path' to text, or to an Error to throw. */
function fakeGh({ repos = [R1, R2], trees = {}, files = {}, branches = {} } = {}) {
  const calls = [];
  return {
    calls,
    async repo(owner, name) {
      calls.push(`repo ${owner}/${name}`);
      const r = repos.find((x) => sameRepo(x, { owner, name }));
      if (!r) throw new Error('Not found');
      return r;
    },
    async branches(owner, name) {
      calls.push(`branches ${owner}/${name}`);
      const b = branches[`${owner}/${name}`];
      if (b instanceof Error) throw b;
      return b || [{ name: 'main', sha: 's' }];
    },
    async tree(owner, name, ref) {
      calls.push(`tree ${owner}/${name}@${ref}`);
      const t = trees[`${owner}/${name}@${ref}`];
      if (!t) throw new Error('No such branch');
      return { truncated: false, entries: t };
    },
    async getFile(owner, name, path, ref) {
      calls.push(`file ${owner}/${name}@${ref}:${path}`);
      const f = files[`${owner}/${name}@${ref}:${path}`];
      if (f instanceof Error) throw f;
      return f === undefined ? null : { text: f, sha: 'sha-' + path };
    },
  };
}

const file = (path) => ({ path, type: 'file' });

test('a file that fails to load after a repository change leaves nothing half-switched', async () => {
  // the issue's example: o1/r1 README.md is open; o2/r2's docs.md cannot be read (it was a
  // directory there; a directory the file list knows opens its README now, see below)
  const gh = fakeGh({
    trees: { 'o2/r2@main': [file('README.md')] },
    files: { 'o2/r2@main:docs.md': new Error('docs.md is not a file') },
  });
  const cur = {
    repo: R1,
    tree: { truncated: false, entries: [file('README.md')], ref: 'main' },
    loc: { owner: 'o1', name: 'r1', ref: 'main', path: 'README.md' },
  };
  const before = structuredClone(cur);
  await assert.rejects(loadLocation(gh, cur, { owner: 'o2', name: 'r2', ref: 'main', path: 'docs.md' }), /not a file/);
  assert.deepEqual(cur, before, 'the current repository, tree and file are untouched');
});

test('on success the repository, tree and file arrive together, all of the new location', async () => {
  const gh = fakeGh({
    trees: { 'o2/r2@main': [file('README.md'), file('docs/a.md')] },
    files: { 'o2/r2@main:docs/a.md': '# A' },
  });
  const cur = { repo: R1, tree: { entries: [], ref: 'main' }, loc: { owner: 'o1', name: 'r1', ref: 'main', path: 'README.md' } };
  const r = await loadLocation(gh, cur, { owner: 'o2', name: 'r2', ref: 'main', path: 'docs/a.md' });
  assert.equal(r.repo, R2);
  assert.equal(r.tree.ref, 'main');
  assert.deepEqual(r.loc, { owner: 'o2', name: 'r2', ref: 'main', path: 'docs/a.md' });
  assert.equal(r.file.text, '# A');
  assert.equal(r.same, false);
  assert.deepEqual(await r.branches, [{ name: 'main', sha: 's' }]);
});

test('the default branch and README are filled in, a missing file is new, a dead tree is empty', async () => {
  const gh = fakeGh({ trees: { 'o2/r2@main': [file('docs/x.md'), file('Readme.md')] }, files: { 'o2/r2@main:Readme.md': 'hi' } });
  const r = await loadLocation(gh, { repo: null, tree: null, loc: null }, { owner: 'O2', name: 'R2' });
  assert.deepEqual(r.loc, { owner: 'o2', name: 'r2', ref: 'main', path: 'Readme.md' });
  assert.equal(r.file.text, 'hi');

  const n = await loadLocation(gh, { repo: null, tree: null, loc: null }, { owner: 'o2', name: 'r2', ref: 'main', path: 'new.md' });
  assert.equal(n.file, null);

  // a branch without a file list and no path: nothing to open, but nothing fails
  const e = await loadLocation(gh, { repo: null, tree: null, loc: null }, { owner: 'o2', name: 'r2', ref: 'gone' });
  assert.deepEqual(e.tree, { truncated: false, entries: [], ref: 'gone' });
  assert.equal(e.loc.path, undefined);
  assert.equal(e.file, undefined);
});

test('within the repository the tree is reused, and the open file is not read again', async () => {
  const gh = fakeGh();
  const tree = { truncated: false, entries: [file('a.md')], ref: 'main' };
  const loc = { owner: 'o1', name: 'r1', ref: 'main', path: 'a.md' };
  const r = await loadLocation(gh, { repo: R1, tree, loc }, { ...loc });
  assert.equal(r.tree, tree);
  assert.equal(r.same, true);
  assert.equal(r.branches, null);
  assert.deepEqual(gh.calls, []);
});

test('a file open in another tab is not read again either; its repository and file list are', async () => {
  const gh = fakeGh({ trees: { 'o2/r2@main': [file('b.md')] } });
  const want = { owner: 'o2', name: 'r2', ref: 'main', path: 'b.md' };
  const isOpen = (l) => l.owner === 'o2' && l.path === 'b.md';
  const r = await loadLocation(gh, { repo: R1, tree: null, loc: { owner: 'o1', name: 'r1', ref: 'main', path: 'a.md' }, isOpen }, want);
  assert.equal(r.same, true);
  assert.equal(r.file, undefined);
  assert.deepEqual(r.tree.entries.map((e) => e.path), ['b.md']);
  assert.ok(!gh.calls.some((c) => c.startsWith('file')), gh.calls.join());
});

test('a repository that cannot be read rejects before anything else is asked', async () => {
  const gh = fakeGh();
  await assert.rejects(loadLocation(gh, { repo: R1, tree: null, loc: null }, { owner: 'x', name: 'y', ref: 'main', path: 'a.md' }));
  assert.deepEqual(gh.calls, ['repo x/y']);
});

test('a failed branch list does not fail the location (and never rejects unhandled)', async () => {
  const gh = fakeGh({ trees: { 'o2/r2@main': [file('a.md')] }, files: { 'o2/r2@main:a.md': 'x' }, branches: { 'o2/r2': new Error('rate limit') } });
  const r = await loadLocation(gh, { repo: null, tree: null, loc: null }, { owner: 'o2', name: 'r2', ref: 'main', path: 'a.md' });
  assert.equal(await r.branches, null);
});

test('a slow branch list of a previous repository is dropped', async () => {
  // the issue's example: A's list (many pages) arrives after B's
  const branches = latest();
  let shown = null;
  const apply = (current, list) => { if (current()) shown = list; };
  const forA = branches.begin();
  const forB = branches.begin();
  apply(forB, ['b-main']);
  apply(forA, ['a-1', 'a-2']);
  assert.deepEqual(shown, ['b-main']);
});

test('defaultFile prefers the README, then a top-level file', () => {
  assert.equal(defaultFile([file('docs/a.md'), file('README.markdown')]), 'README.markdown');
  assert.equal(defaultFile([file('docs/a.md'), file('b.md')]), 'b.md');
  assert.equal(defaultFile([file('docs/a.md'), file('x.txt')]), 'docs/a.md');
  assert.equal(defaultFile([file('x.txt')]), undefined);
});

test('a directory opens its README; a file that is not text is refused, changing nothing', async () => {
  const gh = fakeGh({
    trees: { 'o2/r2@main': [file('README.md'), { path: 'docs', type: 'dir' }, file('docs/readme.md'), { path: 'img', type: 'dir' },
      file('img/logo.png'), { ...file('big.json'), size: 3e6 }, file('data.bin.txt'), file('latin.txt')] },
    files: { 'o2/r2@main:docs/readme.md': 'docs', 'o2/r2@main:README.md': 'top' },
  });
  gh.getFile = async (owner, name, path) => {
    gh.calls.push(`file ${path}`);
    if (path === 'data.bin.txt') return { text: null, sha: 's', size: 9, binary: true };
    if (path === 'latin.txt') return { text: null, sha: 's', size: 9, binary: true, notUtf8: true };
    return { text: path, sha: 's' };
  };
  const cur = { repo: null, tree: null, loc: null };
  const want = (path) => ({ owner: 'o2', name: 'r2', ref: 'main', path });
  assert.equal((await loadLocation(gh, cur, want('docs'))).loc.path, 'docs/readme.md');
  assert.equal((await loadLocation(gh, cur, want('img'))).loc.path, 'README.md', 'no README of its own: the repository\'s');
  const refused = (path, kind) => assert.rejects(loadLocation(gh, cur, want(path)), (e) => e instanceof NotTextError && e.notText === kind && e.loc.path === path);
  gh.calls.length = 0;
  await refused('img/logo.png', 'binary');
  await refused('big.json', 'large');
  assert.ok(!gh.calls.some((c) => c.startsWith('file ')), 'known by name or size: not even read');
  await refused('data.bin.txt', 'binary');
  await refused('latin.txt', 'encoding');
  // what an earlier try found is not read again
  gh.calls.length = 0;
  await assert.rejects(loadLocation(gh, { ...cur, notText: (l) => (l.path === 'latin.txt' ? 'encoding' : '') }, want('latin.txt')), NotTextError);
  assert.ok(!gh.calls.some((c) => c.startsWith('file ')));
  assert.deepEqual(cur, { repo: null, tree: null, loc: null });
  assert.equal(defaultFile([file('a/README.md'), file('b.md')], 'a'), 'a/README.md');
  assert.equal(defaultFile([file('a/b/README.md'), file('a/x.md'), file('b.md')], 'a'), 'a/x.md', 'not a README further down');
});

test('a restored tab is closed only when the repository was read; a hidden one is kept (#123)', async () => {
  // signed out (or the sign-in expired): GitHub answers 404 for a private repository
  const answer = (routes) => async (url) => {
    const r = routes[url.replace('https://api.github.com', '')];
    return r ? { ok: true, status: 200, headers: new Map(), json: async () => r }
      : { ok: false, status: 404, headers: new Map(), json: async () => ({ message: 'Not Found' }) };
  };
  const want = { owner: 'o', name: 'private', ref: 'main', path: 'plan.md' };
  const e = await loadLocation(new GitHub(null, answer({})), {}, want).catch((x) => x);
  assert.equal(e.status, 404);
  assert.equal(restoredTabFailed(e), 'hidden', 'not "no longer on GitHub"');
  // the repository was read, and then GitHub had nothing where the file was (its blob, here)
  const repo = { owner: { login: 'o' }, name: 'private', full_name: 'o/private', private: true, default_branch: 'main', permissions: { push: true } };
  const gh = new GitHub('T', answer({
    '/repos/o/private': repo,
    '/repos/o/private/git/trees/main?recursive=1': { truncated: false, tree: [{ path: 'plan.md', type: 'blob', sha: 'sp', size: 2000 }] },
    '/repos/o/private/contents/plan.md?ref=main': { type: 'file', sha: 'sp', size: 2000, encoding: 'none', content: '' },
  }));
  const g = await loadLocation(gh, {}, want).catch((x) => x);
  assert.equal(g.status, 404);
  assert.equal(restoredTabFailed(g), 'close');
  // anything else keeps the tab, without a word about signing in
  assert.equal(restoredTabFailed(Object.assign(new Error('offline'), { status: 0 })), null);
  assert.equal(restoredTabFailed(Object.assign(new Error('x'), { status: 500, repoUnread: true })), null);
  assert.equal(restoredTabFailed(new NotTextError(want, 'binary', 1)), null);
});

test('a directory with no README opens one of its own files, not the repository\'s README (#129)', () => {
  const files = [file('README.md'), file('docs/guide.md'), file('docs/index.md'), file('docs/deep/a.md'), file('docs/x.txt')];
  assert.equal(defaultFile(files, 'docs'), 'docs/index.md');
  assert.equal(defaultFile(files.filter((f) => f.path !== 'docs/index.md'), 'docs'), 'docs/guide.md');
  assert.equal(defaultFile([file('README.md'), file('docs/deep/a.md')], 'docs'), 'docs/deep/a.md', 'one further down');
  assert.equal(defaultFile([file('README.md'), file('docs/x.txt')], 'docs'), 'README.md', 'no Markdown in it: the repository\'s');
  assert.equal(defaultFile([file('docs-old/a.md'), file('b.md')], 'docs'), 'b.md', 'not a directory of a longer name');
});

test('a branch switched to without the open file opens its README, saying so; a new file is not made (#129)', async () => {
  const gh = fakeGh({
    trees: { 'o1/r1@main': [file('README.md')], 'o1/r1@feature': [file('README.md'), file('docs/feature.md')] },
    files: { 'o1/r1@main:README.md': 'main', 'o1/r1@feature:docs/feature.md': 'f' },
  });
  const cur = { repo: R1, tree: null, loc: { owner: 'o1', name: 'r1', ref: 'feature', path: 'docs/feature.md' } };
  const want = { owner: 'o1', name: 'r1', ref: 'main', path: 'docs/feature.md' };
  const r = await loadLocation(gh, cur, { ...want, elseDefault: true });
  assert.equal(r.loc.path, 'README.md');
  assert.equal(r.file.text, 'main');
  assert.equal(r.missing, 'docs/feature.md');
  // on a branch that has it: that file; any other navigation to a missing path: a new file, as before
  const there = await loadLocation(gh, cur, { ...want, ref: 'feature', elseDefault: true });
  assert.equal(there.loc.path, 'docs/feature.md');
  assert.equal(there.missing, undefined);
  const asked = await loadLocation(gh, cur, want);
  assert.equal(asked.loc.path, 'docs/feature.md');
  assert.equal(asked.file, null);
  // a file list GitHub cut short cannot tell: the path is tried
  gh.tree = async () => ({ truncated: true, entries: [file('README.md')] });
  const cut = await loadLocation(gh, cur, { ...want, elseDefault: true });
  assert.equal(cut.loc.path, 'docs/feature.md');
  assert.equal(cut.missing, undefined);
});

test('a restored tab whose file GitHub no longer has is closed, unless a draft keeps it (#129)', async () => {
  const gh = fakeGh({ trees: { 'o1/r1@main': [file('README.md')] }, files: { 'o1/r1@main:README.md': 'hi' } });
  const none = { repo: null, tree: null, loc: null };
  const want = { owner: 'o1', name: 'r1', ref: 'main', path: 'docs/x.md' };
  const r = await loadLocation(gh, none, want);
  assert.equal(r.file, null);
  assert.equal(restoredTabMissing(r, want, false), true);
  assert.equal(restoredTabMissing(r, want, true), false, 'a new file begun earlier, with a draft');
  const readme = { ...want, path: 'README.md' };
  assert.equal(restoredTabMissing(await loadLocation(gh, none, readme), readme, false), false);
  const same = await loadLocation(gh, { ...none, isOpen: () => true }, want);
  assert.equal(restoredTabMissing(same, want, false), false, 'open already: not read, so not known');
});
