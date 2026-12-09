import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  shouldKeepVersion, pruneVersions, moveVersions, pruneBin, binExpires, parseDraftKey, draftKeyOf, describeKey, textSize,
  validRef, validPath, VERSION_EVERY, KEEP_VERSIONS, KEEP_GONE, MAX_BIN, DRAFT_PREFIX, SCRATCH_KEY,
} from '../src/history.js';
// (a namespace too, so that a missing export fails its own test only)
import * as H from '../src/history.js';

const MIN = 60e3;
const DAY = 24 * 3600e3;

test('a draft being edited becomes a version every five minutes at most', () => {
  const t = 1e12;
  // the first save of a draft: nothing was stored before it
  assert.equal(shouldKeepVersion(null, null, t), false);
  // a draft stored, no version yet: it is kept
  assert.equal(shouldKeepVersion(null, { text: 'a', at: t - 1000 }, t), true);
  // typing on: not within five minutes of the last version
  assert.equal(shouldKeepVersion({ text: 'a', at: t - MIN }, { text: 'ab', at: t - 400 }, t), false);
  assert.equal(shouldKeepVersion({ text: 'a', at: t - VERSION_EVERY }, { text: 'ab', at: t - 400 }, t), true);
  // the same text as the last version is not kept twice
  assert.equal(shouldKeepVersion({ text: 'a', at: t - DAY }, { text: 'a', at: t - DAY }, t), false);
  // yesterday's draft, left two minutes after its last version, is kept when today's typing replaces it
  assert.equal(shouldKeepVersion({ text: 'a', at: t - DAY - 2 * MIN }, { text: 'abc', at: t - DAY }, t), true);
  // a clock gone back does not stop versions for good
  assert.equal(shouldKeepVersion({ text: 'a', at: NaN }, { text: 'b', at: t }, t), true);
});

test('a draft keeps its last dozen versions, and those of a draft that is gone go after 30 days', () => {
  const now = 1e12;
  const entries = [];
  let id = 0;
  for (let i = 0; i < 15; i++) entries.push({ id: ++id, key: 'k1', at: now - i * VERSION_EVERY });
  for (let i = 0; i < 3; i++) entries.push({ id: ++id, key: 'k2', at: now - (29 + i) * DAY });
  // counting only (just after a version was added)
  assert.deepEqual(pruneVersions(entries, null, now), [13, 14, 15]);
  // k2 has no draft any more: its versions older than 30 days go; k1 still has one
  assert.deepEqual(pruneVersions(entries, new Set(['k1']), now).sort((a, b) => a - b), [13, 14, 15, 17, 18]);
  // a live draft keeps old versions
  assert.deepEqual(pruneVersions(entries, new Set(['k1', 'k2']), now), [13, 14, 15]);
  assert.equal(KEEP_VERSIONS, 12);
  // of two at one time the later stored stays
  const tie = Array.from({ length: KEEP_VERSIONS + 1 }, (_, i) => ({ id: i + 1, key: 'k', at: now }));
  assert.deepEqual(pruneVersions(tie, null, now), [1]);
});

test('the bin keeps a draft 30 days, and at most MAX_BIN of them', () => {
  const now = 1e12;
  assert.deepEqual(pruneBin([
    { id: 1, binned: now - KEEP_GONE - 1 },
    { id: 2, binned: now - KEEP_GONE + 1000 },
    { id: 3, binned: NaN },
  ], now).sort(), [1, 3]);
  assert.equal(binExpires({ binned: now }), now + KEEP_GONE);
  const many = Array.from({ length: MAX_BIN + 2 }, (_, i) => ({ id: i + 1, binned: now - i }));
  assert.deepEqual(pruneBin(many, now), [MAX_BIN + 1, MAX_BIN + 2]);
});

test('draft keys are read back strictly', () => {
  const loc = { owner: 'octo-cat', name: 'my.repo_1', ref: 'feature/x-1', path: 'docs/a b/README.md' };
  const key = draftKeyOf(loc);
  assert.equal(key, 'meditor:draft:octo-cat/my.repo_1@feature/x-1:docs/a b/README.md');
  assert.deepEqual(parseDraftKey(key), loc);
  // a path may hold ':' and '@'; the ref may hold '@' (not '@{')
  assert.deepEqual(parseDraftKey(`${DRAFT_PREFIX}o/n@v@1:a:b@c.md`), { owner: 'o', name: 'n', ref: 'v@1', path: 'a:b@c.md' });
  for (const bad of [
    'meditor:draft:o/n@main', // no path
    'meditor:draft:o/n@main:', // empty path
    'meditor:draft:o@main:a.md', // no name
    'meditor:draft:o/n/x@main:a.md', // '/' in the name
    'meditor:draft:o/n@:a.md', // no ref
    'meditor:draft:o/n@a..b:a.md',
    'meditor:draft:o/n@a b:a.md',
    'meditor:draft:o/n@main:/etc/passwd',
    'meditor:draft:o/n@main:a/../../b.md',
    'meditor:draft:o/n@main:a//b.md',
    'meditor:draft:o/n@main:a\u0000.md',
    'meditor:draft:o/n@main:a\n.md',
    'meditor:draft:__proto__',
    'meditor:scratch',
    'meditor:token',
    'meditor:draft:' + 'o'.repeat(101) + '/n@main:a.md',
    `meditor:draft:o/n@main:${'a'.repeat(1025)}`,
    null, 42, {},
  ]) assert.equal(parseDraftKey(bad), null, String(bad));
  assert.equal(validRef('main'), true);
  assert.equal(validRef('refs/heads/x.lock'), false);
  assert.equal(validRef('x@{1}'), false);
  assert.equal(validPath('.github/workflows/a.yml'), true);
});

test('the keys are those the page stores drafts under', () => {
  const ui = readFileSync(new URL('../src/ui/context.js', import.meta.url), 'utf8');
  assert.ok(ui.includes(`draft: '${DRAFT_PREFIX}'`));
  assert.ok(ui.includes(`scratch: '${SCRATCH_KEY}'`));
  assert.ok(ui.includes(`localDraft: '${H.LOCAL_DRAFT_PREFIX}'`));
});

test('the drafts of files on this computer open in tabs of their own are live: their versions are kept', () => {
  // #127: pruning took them for drafts that are gone, and dropped their versions after 30 days
  const { isDraftKey } = H;
  for (const k of [SCRATCH_KEY, 'meditor:draft:o/r@main:a.md', 'meditor:file:abc123']) assert.ok(isDraftKey(k), k);
  for (const k of ['meditor:prefs', 'meditor:tabs', 'meditor:local', 'meditor:recent']) assert.ok(!isDraftKey(k), k);
  const ui = readFileSync(new URL('../src/ui/drafthistory.js', import.meta.url), 'utf8');
  assert.match(ui, /if \(isDraftKey\(k\)\) live\.add\(k\)/);
  const now = 1e12;
  const keys = ['meditor:file:abc123', 'meditor:draft:o/r@main:a.md', 'meditor:prefs'];
  const entries = [{ id: 1, key: 'meditor:file:abc123', at: now - 31 * DAY }, { id: 2, key: 'meditor:draft:o/r@main:a.md', at: now - 31 * DAY }];
  assert.deepEqual(pruneVersions(entries, new Set(keys.filter(isDraftKey)), now), []);
});

test('draft keys are described for people', () => {
  assert.deepEqual(describeKey(SCRATCH_KEY), { path: 'scratchpad', where: 'this browser', scratch: true });
  const d = describeKey('meditor:draft:o/n@main:docs/x.md');
  assert.equal(d.path, 'docs/x.md');
  assert.equal(d.where, 'o/n @ main');
  assert.equal(describeKey('meditor:prefs'), null);
  assert.equal(textSize(''), '0 characters · 0 lines');
  assert.equal(textSize('a'), '1 character · 1 line');
  assert.equal(textSize('ab\ncd\n'), '6 characters · 3 lines');
});

test('the versions of a file moved go with it, and keep the dozen newest there', () => {
  const A = draftKeyOf({ owner: 'o', name: 'r', ref: 'main', path: 'a.md' });
  const Z = draftKeyOf({ owner: 'o', name: 'r', ref: 'main', path: 'docs/z.md' });
  const now = 1e12;
  const entries = [
    ...Array.from({ length: 10 }, (_, i) => ({ id: i + 1, key: A, text: `a${i}`, at: now - i * VERSION_EVERY })),
    // versions left at the new path by a file that was there before, older
    ...Array.from({ length: 4 }, (_, i) => ({ id: 20 + i, key: Z, text: `z${i}`, at: now - (20 + i) * VERSION_EVERY })),
  ];
  const { put, del } = moveVersions(entries, A, Z);
  assert.equal(put.length, 10);
  assert.ok(put.every((e) => e.key === Z && e.id <= 10));
  assert.equal(put[0].text, 'a0');
  // 14 under the new key: the two oldest go
  assert.deepEqual(del.sort((a, b) => a - b), [22, 23]);
  // the entries handed in are not changed
  assert.equal(entries[0].key, A);
  assert.deepEqual(moveVersions(entries, A, A), { put: [], del: [] });
  assert.deepEqual(moveVersions([], A, Z), { put: [], del: [] });
});
