// #31: opening a location reads everything before the editor takes any of it over.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadLocation, latest, defaultFile, sameRepo, NotTextError, restoredTabFailed, restoredTabMissing,
  treeKey, blobKey, mayShow, keptBlob, cachedLocation, evictions, recheck,
} from '../src/nav.js';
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

// ---------------------------------------------------------------- what was read, kept (#132)

const KEPT_TREE = { truncated: false, ref: 'main', etag: 'W/"t1"', entries: [
  { path: 'docs', type: 'dir' },
  { path: 'docs/a.md', type: 'file', sha: 'b1', size: 10 },
  { path: 'logo.png', type: 'file', sha: 'b2', size: 100 },
  { path: 'big.md', type: 'file', sha: 'b3', size: 50e6 },
] };
const KEPT = { repo: { ...R1, etag: 'W/"r1"' }, tree: KEPT_TREE };
const WANT = { owner: 'O1', name: 'R1', ref: 'main', path: 'docs/a.md' };

test('kept: keys, and who may see what was kept', () => {
  assert.equal(treeKey({ owner: 'Octo', name: 'Notes', ref: 'Main' }), 'tree:octo/notes@Main');
  assert.equal(blobKey('abc'), 'blob:abc');
  assert.equal(mayShow(null, { signedIn: true }), false);
  assert.equal(mayShow({ private: false }, { signedIn: false }), true);
  assert.equal(mayShow({ private: true, user: 'me' }, { signedIn: false }), false, 'signed out: not a private repository’s');
  assert.equal(mayShow({ private: true, user: 'me' }, { signedIn: true }), true, 'signed in, before GitHub says as whom');
  assert.equal(mayShow({ private: true, user: 'me' }, { signedIn: true, login: 'me' }), true);
  assert.equal(mayShow({ private: true, user: 'me' }, { signedIn: true, login: 'you' }), false, 'another account’s');
});

test('kept: a file shown at once from its branch’s file list and its blob’s text, as loadLocation would give it', () => {
  assert.equal(keptBlob(WANT, KEPT), 'b1');
  const blob = { sha: 'b1', text: '# A\n', format: { eol: '\r\n', bom: false, utf8: true } };
  const r = cachedLocation(WANT, KEPT, blob);
  assert.deepEqual(r.loc, { owner: 'o1', name: 'r1', ref: 'main', path: 'docs/a.md' }, 'named as the repository is');
  assert.deepEqual(r.file, { text: '# A\n', format: blob.format, sha: 'b1' });
  assert.equal(r.repo, KEPT.repo);
  assert.equal(r.tree, KEPT_TREE);
  assert.deepEqual(r.known, { repo: KEPT.repo, tree: KEPT_TREE, file: r.file, path: 'docs/a.md' });
  // nothing to show: another blob's text, another branch, another repository, no such file, not text, no path
  assert.equal(cachedLocation(WANT, KEPT, { ...blob, sha: 'b0' }), null);
  assert.equal(cachedLocation(WANT, KEPT, null), null);
  assert.equal(cachedLocation({ ...WANT, ref: 'dev' }, KEPT, blob), null);
  assert.equal(cachedLocation({ ...WANT, name: 'r2' }, KEPT, blob), null);
  assert.equal(keptBlob({ ...WANT, path: 'docs/gone.md' }, KEPT), null);
  assert.equal(keptBlob({ ...WANT, path: 'docs' }, KEPT), null);
  assert.equal(keptBlob({ ...WANT, path: 'logo.png' }, KEPT), null);
  assert.equal(keptBlob({ ...WANT, path: 'big.md' }, KEPT), null);
  assert.equal(keptBlob({ ...WANT, path: undefined }, KEPT), null);
  assert.equal(keptBlob({ owner: 'o1', name: 'r1', path: 'docs/a.md' }, KEPT), null, 'no branch named');
});

test('kept: the least recently used go first, within the limits; those in use stay', () => {
  const seen = [
    { key: 'a', used: 1, bytes: 10 }, { key: 'b', used: 5, bytes: 10 }, { key: 'c', used: 3, bytes: 50 }, { key: 'd', used: 4, bytes: 10 },
  ];
  assert.deepEqual(evictions(seen, {}), []);
  assert.deepEqual(evictions(seen, { maxItems: 2 }).sort(), ['a', 'c']);
  assert.deepEqual(evictions(seen, { maxBytes: 30 }).sort(), ['a', 'c'], 'c does not fit after b and d: it goes, and so does a, older');
  assert.deepEqual(evictions(seen, { maxBytes: 75 }).sort(), ['a']);
  assert.deepEqual(evictions(seen, { maxItems: 1, keep: ['a'] }).sort(), ['b', 'c', 'd']);
});

/** A fake GitHub with ETags: what it is asked with, and whether it answers 304. */
function etagGh({ treeEtag = 'W/"t1"', entries = KEPT_TREE.entries, files = {} } = {}) {
  const calls = [];
  return {
    calls,
    async repo(owner, name, known) {
      calls.push(`repo ${known?.etag || ''}`);
      return known?.etag === 'W/"r1"' ? known : { ...R1, etag: 'W/"r1"' };
    },
    async branches() { return []; },
    async tree(owner, name, ref, known) {
      calls.push(`tree ${known?.etag || ''}`);
      return known?.etag === treeEtag ? known : { truncated: false, entries, etag: treeEtag };
    },
    async getFile(owner, name, path) {
      calls.push(`file ${path}`);
      return files[path] ?? null;
    },
  };
}

test('kept: checked with GitHub, the file is not read again while the file list (unchanged, or changed elsewhere) has it at the same blob', async () => {
  const shown = cachedLocation(WANT, KEPT, { sha: 'b1', text: '# A\n', format: { eol: '\n' } });
  const cur = { repo: null, tree: null, loc: null, known: shown.known };
  // nothing changed: two 304s
  let gh = etagGh();
  let r = await loadLocation(gh, cur, WANT);
  assert.deepEqual(gh.calls, ['repo W/"r1"', 'tree W/"t1"']);
  assert.equal(r.file, shown.file);
  assert.equal(recheck(shown, r), 'same');
  // another file changed: the list is read anew, the file is still at b1
  gh = etagGh({ treeEtag: 'W/"t2"', entries: [...KEPT_TREE.entries, { path: 'new.md', type: 'file', sha: 'b9', size: 1 }] });
  r = await loadLocation(gh, cur, WANT);
  assert.deepEqual(gh.calls, ['repo W/"r1"', 'tree W/"t1"']);
  assert.equal(r.tree.entries.length, 5);
  assert.equal(recheck(shown, r), 'same');
  // the file changed: read
  gh = etagGh({ treeEtag: 'W/"t3"', entries: [{ path: 'docs/a.md', type: 'file', sha: 'b7', size: 10 }], files: { 'docs/a.md': { text: '# A, changed\n', sha: 'b7' } } });
  r = await loadLocation(gh, cur, WANT);
  assert.deepEqual(gh.calls, ['repo W/"r1"', 'tree W/"t1"', 'file docs/a.md']);
  assert.equal(recheck(shown, r), 'changed');
  // the file deleted: getFile's null
  gh = etagGh({ treeEtag: 'W/"t4"', entries: [] });
  r = await loadLocation(gh, cur, WANT);
  assert.equal(recheck(shown, r), 'gone');
  assert.equal(restoredTabMissing(r, WANT, false), true, 'its tab closed, as a restored one’s (#129)');
  // what is known of another repository is not used
  gh = etagGh();
  await loadLocation(gh, { repo: null, tree: null, loc: null, known: shown.known }, { ...WANT, owner: 'o2', name: 'r2' }).catch(() => {});
  assert.deepEqual(gh.calls.slice(0, 1), ['repo ']);
});
