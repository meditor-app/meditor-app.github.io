import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  exportData, exportName, parseImport, planImport, planSummary, applyImport, FORMAT, MAX_FILE, MAX_IMAGE,
} from '../src/transfer.js';

const K1 = 'meditor:draft:o/r@main:README.md';
const K2 = 'meditor:draft:o/r@feature/x:docs/a.md';
const SHA = 'a'.repeat(40);
const PNG = Buffer.from('not really a png').toString('base64');

const sample = () => exportData({
  drafts: [
    { key: K1, text: '# One\n', sha: SHA, at: 5 },
    { key: K2, text: '# Two\n', sha: null, at: 6 },
    { key: 'meditor:draft:o/r@main:../x.md', text: 'bad key, left out', at: 1 },
  ],
  scratch: { text: 'notes', at: 7 },
  images: [
    { doc: K1, path: 'images/one-1.png', rel: 'images/one-1.png', type: 'image/png', base64: PNG, at: 8 },
    { doc: 'meditor:draft:o/r@main:gone.md', path: 'images/g.png', rel: 'images/g.png', type: 'image/png', base64: PNG, at: 9 },
  ],
}, Date.UTC(2026, 11, 3, 12));

test('an export holds every draft, the scratchpad and the images of the drafts', () => {
  const e = sample();
  assert.equal(e.format, FORMAT);
  assert.equal(e.exported, '2026-12-03T12:00:00.000Z');
  assert.deepEqual(e.drafts, [
    { key: K1, repo: 'o/r', ref: 'main', path: 'README.md', text: '# One\n', sha: SHA, at: 5 },
    { key: K2, repo: 'o/r', ref: 'feature/x', path: 'docs/a.md', text: '# Two\n', sha: null, at: 6 },
  ]);
  assert.deepEqual(e.scratch, { text: 'notes', at: 7 });
  assert.deepEqual(e.images.map((i) => i.path), ['images/one-1.png']);
  assert.match(exportName(Date.now()), /^meditor-drafts-\d{4}-\d\d-\d\d\.json$/);
  // and nothing of the sign-in: only these fields exist
  assert.deepEqual(Object.keys(e), ['format', 'version', 'exported', 'drafts', 'scratch', 'images']);
});

test('an export reads back as it was', () => {
  const r = parseImport(JSON.stringify(sample()));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.data.drafts, [
    { key: K1, text: '# One\n', sha: SHA, at: 5 },
    { key: K2, text: '# Two\n', sha: null, at: 6 },
  ]);
  assert.deepEqual(r.data.scratch, { text: 'notes', at: 7 });
  assert.equal(r.data.images.length, 1);
  // a draft without a sha (made before drafts named their version) stays without one
  const old = sample();
  delete old.drafts[0].sha;
  assert.equal('sha' in parseImport(JSON.stringify(old)).data.drafts[0], false);
});

test('a file to import is read strictly', () => {
  const bad = (mutate, re) => {
    const e = sample();
    mutate(e);
    const r = parseImport(typeof e === 'string' ? e : JSON.stringify(e));
    assert.ok(r.error, `accepted: ${re}`);
    assert.match(r.error, re);
  };
  assert.match(parseImport('not json').error, /not JSON/);
  assert.match(parseImport('[]').error, /not a file of meditor/);
  assert.match(parseImport('null').error, /not a file of meditor/);
  assert.match(parseImport(JSON.stringify({ format: 'other' })).error, /not a file of meditor/);
  assert.match(parseImport(' '.repeat(MAX_FILE + 1)).error, /too large/);
  assert.match(parseImport(42).error, /not a text file/);
  bad((e) => { e.version = 2; }, /version 2/);
  bad((e) => { e.token = 'ghp_x'; }, /unknown field "token"/);
  bad((e) => { e.drafts = {}; }, /not a list/);
  bad((e) => { e.drafts[0].key = 'meditor:token'; }, /no valid key/);
  bad((e) => { e.drafts[0].key = 'meditor:draft:o/r@main:/etc/passwd'; }, /no valid key/);
  bad((e) => { e.drafts[0].key = 'meditor:draft:o/r@main:a/../../b'; }, /no valid key/);
  bad((e) => { e.drafts[0].key = 'meditor:draft:o/r@ma in:a.md'; }, /no valid key/);
  bad((e) => { e.drafts[0].repo = 'other/repo'; }, /repository does not match/);
  bad((e) => { e.drafts[0].path = 'x.md'; }, /path does not match/);
  bad((e) => { e.drafts[0].ref = 'dev'; }, /branch does not match/);
  bad((e) => { e.drafts[1].key = K1; e.drafts[1].ref = 'main'; e.drafts[1].path = 'README.md'; }, /twice/);
  bad((e) => { e.drafts[0].text = 5; }, /no text/);
  bad((e) => { e.drafts[0].text = 'x'.repeat(4 * 1024 * 1024 + 1); }, /too long/);
  bad((e) => { e.drafts[0].at = -1; }, /no valid time/);
  bad((e) => { e.drafts[0].at = '5'; }, /no valid time/);
  bad((e) => { e.drafts[0].sha = '../../x'; }, /no valid version/);
  bad((e) => { e.drafts[0].extra = 1; }, /unknown field "extra"/);
  bad((e) => { delete e.drafts[0].text; }, /no "text"/);
  bad((e) => { e.drafts[0] = [1]; }, /not an object/);
  bad((e) => { e.scratch = { text: 'x', at: 1, html: '<script>' }; }, /unknown field "html"/);
  bad((e) => { e.images[0].doc = K2.replace('docs/a.md', 'docs/none.md'); }, /belongs to no draft/);
  bad((e) => { e.images[0].path = '../x.png'; }, /no valid path/);
  bad((e) => { e.images[0].type = 'text/html'; }, /not an image/);
  bad((e) => { e.images[0].base64 = 'abc'; }, /base64/);
  bad((e) => { e.images[0].base64 = 'ab"}'; }, /base64/);
  bad((e) => { e.images[0].base64 = 'A'.repeat(Math.ceil(MAX_IMAGE / 3) * 4 + 4); }, /too large/);
  bad((e) => { e.images.push({ ...e.images[0] }); }, /twice/);
  bad((e) => { e.images[0].rel = 'a\nb'; }, /no valid link/);
});

test('no key of a file to import reaches a prototype', () => {
  for (const json of [
    `{"format":"${FORMAT}","version":1,"drafts":[],"__proto__":{"polluted":1}}`,
    `{"format":"${FORMAT}","version":1,"drafts":[{"key":"${K1}","text":"x","at":1,"__proto__":{"sha":"${SHA}"}}]}`,
    `{"format":"${FORMAT}","version":1,"drafts":[],"scratch":{"text":"x","at":1,"constructor":{"prototype":{"polluted":1}}}}`,
    `{"format":"${FORMAT}","version":1,"drafts":[{"key":"meditor:draft:__proto__/r@main:a.md","text":"x","at":1,"constructor":1}]}`,
  ]) {
    const r = parseImport(json);
    assert.ok(r.error, json);
    assert.equal({}.polluted, undefined);
  }
});

test('an import says what is new, identical or different, and never takes a different draft unasked', () => {
  const { data } = parseImport(JSON.stringify(sample()));
  const local = {
    drafts: new Map([[K1, { text: '# One\n' }], [K2, { text: 'mine, edited' }]]),
    scratch: null,
    images: new Set(),
  };
  const rows = planImport(data, local);
  assert.deepEqual(rows.map((r) => [r.key, r.status, r.take]), [
    ['meditor:scratch', 'new', true],
    [K2, 'differs', false], // o/r @ feature/x before o/r @ main
    [K1, 'same', false],
  ]);
  assert.equal(planSummary(rows), '1 new, 1 identical to yours, 1 different from yours');
  // as the dialog leaves it: the scratchpad comes, the different draft does not; the
  // identical draft brings its image, which is not here
  let a = applyImport(rows, 1000);
  assert.deepEqual(a.put, [{ key: 'meditor:scratch', value: { text: 'notes', at: 1000 } }]);
  assert.deepEqual(a.bin, []);
  assert.deepEqual(a.images.map((i) => i.path), ['images/one-1.png']);
  // the user ticks the different one: it is imported, and the draft here goes into the bin
  rows[1].take = true;
  a = applyImport(rows, 1000);
  assert.deepEqual(a.put[1], { key: K2, value: { text: '# Two\n', sha: null, at: 1000 } });
  assert.deepEqual(a.bin, [{ key: K2, draft: { text: 'mine, edited' } }]);
  // an image already here is not brought again
  local.images.add(`${K1}\nimages/one-1.png`);
  assert.deepEqual(planImport(data, local).find((r) => r.key === K1).images, []);
  assert.equal(planSummary([]), 'nothing');
});
