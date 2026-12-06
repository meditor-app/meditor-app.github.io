// The links the share menu hands out, and the line a meditor link may carry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFragment, formatFragment } from '../src/links.js';
import { meditorLink, githubLink, headingAt, shareMenu } from '../src/sharelink.js';
import { outline } from '../src/quickopen.js';

const BASE = 'https://meditor-app.github.io/';
const loc = { owner: 'o', name: 'r', ref: 'main', path: 'docs/a b.md' };
const repo = { owner: 'o', name: 'r', full: 'o/r', private: false, visibility: 'public', defaultBranch: 'main' };

test('a fragment may carry a line, of a file', () => {
  const at = { ...loc, line: 12 };
  assert.equal(formatFragment(at), '#repo=o/r&ref=main&path=docs/a%20b.md&line=12');
  assert.deepEqual(parseFragment(formatFragment(at)), at);
  // anything but a positive whole number is no line; the file is still named
  for (const bad of ['0', '-3', '1.5', 'x', '12abc', '01', '99999999']) {
    assert.deepEqual(parseFragment(`#repo=o/r&path=a.md&line=${bad}`), { owner: 'o', name: 'r', path: 'a.md' }, bad);
  }
  // without a file, no line
  assert.deepEqual(parseFragment('#repo=o/r&line=3'), { owner: 'o', name: 'r' });
  assert.equal(formatFragment({ owner: 'o', name: 'r', line: 3 }), '#repo=o/r');
});

test('a meditor link names the file; the branch only if it is not the default one', () => {
  assert.equal(meditorLink(BASE, loc, { defaultBranch: 'main' }), `${BASE}#repo=o/r&path=docs/a%20b.md`);
  assert.equal(meditorLink(BASE, { ...loc, ref: 'feat/x' }, { defaultBranch: 'main' }), `${BASE}#repo=o/r&ref=feat/x&path=docs/a%20b.md`);
  // the default branch unknown: named
  assert.equal(meditorLink(BASE, loc), `${BASE}#repo=o/r&ref=main&path=docs/a%20b.md`);
  // the page's own address, whatever it is (a dev server, the forwarding page), without its fragment
  assert.equal(meditorLink('http://localhost:8000/meditor/#repo=x/y', loc, { defaultBranch: 'main' }), 'http://localhost:8000/meditor/#repo=o/r&path=docs/a%20b.md');
  assert.equal(meditorLink(BASE, loc, { defaultBranch: 'main', line: 7 }), `${BASE}#repo=o/r&path=docs/a%20b.md&line=7`);
  // line 1 is where a file opens anyway
  assert.equal(meditorLink(BASE, loc, { defaultBranch: 'main', line: 1 }), `${BASE}#repo=o/r&path=docs/a%20b.md`);
  // what it links to is what the router opens
  assert.deepEqual(parseFragment(new URL(meditorLink(BASE, loc, { line: 7 })).hash), { ...loc, line: 7 });
});

test('a GitHub link: the file, a line of it, a heading', () => {
  const url = 'https://github.com/o/r/blob/main/docs/a%20b.md';
  assert.equal(githubLink(loc), url);
  assert.equal(githubLink(loc, { line: 4, markdown: true }), `${url}?plain=1#L4`);
  assert.equal(githubLink({ ...loc, path: 'x.py' }, { line: 4 }), 'https://github.com/o/r/blob/main/x.py#L4');
  assert.equal(githubLink(loc, { slug: 'über-uns' }), `${url}#%C3%BCber-uns`);
  assert.equal(githubLink({ ...loc, ref: 'feat/x' }), 'https://github.com/o/r/blob/feat/x/docs/a%20b.md');
});

test('the heading a line is under', () => {
  const hs = outline('intro\n# One\ntext\n\n## Two\nmore\n# One\n');
  assert.equal(headingAt(hs, 0), null);
  assert.equal(headingAt(hs, 1).text, 'One');
  assert.equal(headingAt(hs, 3).text, 'One');
  assert.equal(headingAt(hs, 5).text, 'Two');
  assert.equal(headingAt(hs, 6).slug, 'one-1'); // as GitHub tells two apart
});

test('the share menu', () => {
  const at0 = shareMenu({ base: BASE, loc, repo, line: 0, markdown: true });
  assert.deepEqual(at0.items.map((i) => i.label), ['meditor link', 'GitHub link']);
  assert.equal(at0.note, '');
  const heading = { text: 'Two', slug: 'two', line: 4, level: 2 };
  const m = shareMenu({ base: BASE, loc, repo, line: 5, heading, markdown: true });
  assert.deepEqual(m.items.map((i) => [i.label, i.url]), [
    ['meditor link', `${BASE}#repo=o/r&path=docs/a%20b.md`],
    ['meditor link to line 6', `${BASE}#repo=o/r&path=docs/a%20b.md&line=6`],
    ['GitHub link', 'https://github.com/o/r/blob/main/docs/a%20b.md'],
    ['GitHub link to “Two”', 'https://github.com/o/r/blob/main/docs/a%20b.md#two'],
  ]);
  // no heading above (or not Markdown): the line
  const code = shareMenu({ base: BASE, loc: { ...loc, path: 'x.py' }, repo, line: 2 });
  assert.equal(code.items[3].url, 'https://github.com/o/r/blob/main/x.py#L3');
  // who the links work for
  assert.match(shareMenu({ base: BASE, loc, repo: { ...repo, private: true, visibility: 'private' } }).note, /o\/r is private: .*who can read it/);
  assert.match(shareMenu({ base: BASE, loc, repo: { ...repo, private: true, visibility: 'internal' } }).note, /internal/);
});
