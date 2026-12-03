// Link completion and the broken-link check (linkassist.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  analyze, headingAnchors, brokenLinks, encodeSegment, completionContext, candidates,
  anchorCandidates, suggest,
} from '../src/linkassist.js';
import { renderMarkdown, slugify } from '../src/markdown.js';
import { resolveRef } from '../src/links.js';
import { assertLinear } from './timing.js';

const TREE = [
  { path: 'README.md', type: 'file' },
  { path: '.github', type: 'dir' },
  { path: '.github/ci.yml', type: 'file' },
  { path: 'docs', type: 'dir' },
  { path: 'docs/setup.md', type: 'file' },
  { path: 'docs/my notes (old).md', type: 'file' },
  { path: 'docs/images', type: 'dir' },
  { path: 'docs/images/shot.png', type: 'file' },
  { path: 'docs/guide.md', type: 'file' },
  { path: 'diagram.svg', type: 'file' },
  { path: 'data.csv', type: 'file' },
];
const labels = (items) => items.map((i) => i.label);
const at = (s) => [s.replace('|', ''), s.indexOf('|')];

test('anchors are the ids the renderer gives headings, repeats numbered like GitHub', () => {
  const text = '# Install\n\n## Install\n\n### Install\n\n# *Hello*, `world` & co!\n\n- # In a list\n\n```\n# not a heading\n```\n';
  const h = headingAnchors(text);
  assert.deepEqual(h.map((x) => x.slug), ['install', 'install-1', 'install-2', 'hello-world--co', 'in-a-list']);
  assert.deepEqual(h.map((x) => x.text), ['Install', 'Install', 'Install', 'Hello, world & co!', 'In a list']);
  assert.deepEqual(h.map((x) => x.line), [0, 2, 4, 6, 8]);
  // the very slugs of the rendered page
  const html = renderMarkdown(text);
  for (const x of h) assert.ok(html.includes(`id="user-content-${x.slug}"`), x.slug);
  assert.equal(slugify('Hello, world & co!'), 'hello-world--co');
});

test('the links of a document are found as the renderer reads them, each on its line', () => {
  const text = [
    'See [setup](docs/setup.md) and ![shot](docs/images/shot.png "title").', // 0
    '',
    '`[not](a-link.md)` and', // 2
    '',
    '```',
    '[nor](this.md)',
    '```',
    '',
    'A [reference][r] link.', // 8
    '',
    '[r]: docs/guide.md', // 10
    '',
    '<p><img src="diagram.svg"> <a href="data.csv">data</a></p>', // 12
    '',
    '- one', // 14
    '- two [x](#install)', // 15
  ].join('\n');
  const { links } = analyze(text);
  assert.deepEqual(links.map((l) => [l.url, l.image, l.line]), [
    ['docs/setup.md', false, 0],
    ['docs/images/shot.png', true, 0],
    ['docs/guide.md', false, 10],
    ['diagram.svg', true, 12],
    ['data.csv', false, 12],
    ['#install', false, 15],
  ]);
});

test('broken links: missing files and images, and anchors to no heading of this file', () => {
  const text = [
    '# Install', // 0
    '',
    '[ok](docs/setup.md) [dir](docs/) [root](/README.md) [self](README.md#install)', // 2
    '[gone](docs/old.md) ![gone](docs/images/nope.png)', // 3
    '[a](#install) [b](#INSTALL) [c](#nowhere) [d](README.md#nowhere)', // 4
    '[web](https://example.com/x.md) [mail](mailto:a@b.c) [up](../../issues) [empty](#)', // 5
    '[other file anchor](docs/setup.md#whatever)', // 6
    '[spaced](docs/my%20notes%20%28old%29.md) [angle](<docs/my notes (old).md>)', // 7
    '<img src="pasted.png">', // 8
  ].join('\n');
  const broken = brokenLinks(text, 'README.md', TREE, { known: new Set(['pasted.png']) });
  assert.deepEqual(broken.map((b) => [b.line, b.url, b.why]), [
    [3, 'docs/old.md', 'file'],
    [3, 'docs/images/nope.png', 'file'],
    [4, '#nowhere', 'anchor'],
    [4, 'README.md#nowhere', 'anchor'],
  ]);
  // without a tree only anchors are checked; the scratchpad has no files to check
  assert.deepEqual(brokenLinks(text, 'README.md', null).map((b) => b.url), ['#nowhere', 'README.md#nowhere']);
  assert.deepEqual(brokenLinks(text, null, TREE).map((b) => b.url), ['#nowhere']);
  // in a subdirectory, relative to it
  assert.deepEqual(brokenLinks('[a](setup.md) [b](../README.md) [c](images/shot.png) [d](setup.md/x)', 'docs/guide.md', TREE)
    .map((b) => b.url), ['setup.md/x']);
});

test('a raw HTML anchor is a target too', () => {
  const text = '<a name="here"></a>\n\n[go](#here) [no](#there)\n';
  assert.deepEqual(brokenLinks(text, 'a.md', TREE).map((b) => b.url), ['#there']);
});

test('path segments are encoded so that resolveRef reads the name back', () => {
  for (const name of ['my notes (old).md', 'a#b?c.md', '100%.md', 'čeština.md', "it's [x].md", 'tab\there.md']) {
    const enc = encodeSegment(name);
    assert.doesNotMatch(enc, /[\s()#?<>[\]]/, enc);
    assert.equal(resolveRef(`docs/${enc}`, { path: 'README.md' }).path, `docs/${name}`);
  }
  assert.equal(encodeSegment('čeština.md'), 'čeština.md');
  assert.equal(encodeSegment('a b.md'), 'a%20b.md');
});

test('the caret is in a link destination after "](", "![...](", a reference definition or src=', () => {
  const ctx = (s) => {
    const [t, c] = at(s);
    const r = completionContext(t, c);
    return r && { value: r.value, image: r.image, rest: t.slice(r.start, r.end) };
  };
  assert.deepEqual(ctx('see [text](docs/se|'), { value: 'docs/se', image: false, rest: 'docs/se' });
  assert.deepEqual(ctx('![alt [nested]](im|ages/x.png "t")'), { value: 'im', image: true, rest: 'images/x.png' });
  assert.deepEqual(ctx('[a](<doc|'), { value: 'doc', image: false, rest: 'doc' });
  assert.deepEqual(ctx('[x](a.md#ins|tall)'), { value: 'a.md#ins', image: false, rest: 'a.md#install' });
  assert.deepEqual(ctx('[a](docs/|#install)'), { value: 'docs/', image: false, rest: 'docs/' });
  assert.deepEqual(ctx('  [ref]: docs/|'), { value: 'docs/', image: false, rest: 'docs/' });
  assert.deepEqual(ctx('<img alt="" src="pic|'), { value: 'pic', image: true, rest: 'pic' });
  assert.deepEqual(ctx("<a href='d|'>"), { value: 'd', image: false, rest: 'd' });
  assert.equal(ctx('[^note]: d|'), null); // a footnote
  assert.equal(ctx('`[x](d|'), null); // in code
  assert.equal(ctx('[x](a b|'), null); // past the destination
  assert.equal(ctx('[x](a.md) more|'), null);
  assert.equal(ctx('no link](d|'), null);
  assert.equal(ctx('\\[x](d|'.replace('\\[', '[').replace('](', '\\](')), null); // an escaped ']'
});

test('candidates: the entries of the directory typed, dirs first, filtered by the name', () => {
  assert.deepEqual(labels(candidates('', '', TREE)), ['docs/', 'data.csv', 'diagram.svg', 'README.md']);
  assert.deepEqual(labels(candidates('d', '', TREE)), ['docs/', 'data.csv', 'diagram.svg', 'README.md']); // 'README.md' contains a d
  assert.deepEqual(labels(candidates('DI', '', TREE)), ['diagram.svg']);
  assert.deepEqual(labels(candidates('.', '', TREE)), ['.github/', 'data.csv', 'diagram.svg', 'README.md']);
  assert.deepEqual(labels(candidates('docs/', '', TREE)), ['images/', 'guide.md', 'my notes (old).md', 'setup.md', '../']);
  // relative to the document's directory, encoded, and going up
  const inDocs = candidates('', 'docs', TREE);
  assert.deepEqual(labels(inDocs), ['images/', 'guide.md', 'my notes (old).md', 'setup.md', '../']);
  assert.equal(inDocs.find((c) => c.label.startsWith('my')).value, 'my%20notes%20%28old%29.md');
  assert.equal(inDocs.at(-1).value, '../');
  assert.deepEqual(labels(candidates('../', 'docs', TREE)), ['docs/', 'data.csv', 'diagram.svg', 'README.md']);
  assert.equal(candidates('docs/', '', TREE).at(-1).value, ''); // 'docs/' and up is the start
  assert.equal(candidates('./', 'docs', TREE).at(-1).value, './../');
  assert.deepEqual(labels(candidates('my%20n', 'docs', TREE)), ['my notes (old).md']);
  assert.deepEqual(labels(candidates('/docs/se', 'docs/images', TREE)), ['setup.md']);
  assert.deepEqual(candidates('../../', '', TREE), []); // out of the repository
  // an image's: images before other files
  assert.deepEqual(labels(candidates('', '', TREE, { image: true })), ['docs/', 'diagram.svg', 'data.csv', 'README.md']);
  // a name that starts with the text comes before one that only contains it
  assert.deepEqual(labels(candidates('s', 'docs', TREE)), ['images/', 'setup.md', 'my notes (old).md']);
});

test('anchor candidates match the anchor or the heading text', () => {
  const h = headingAnchors('# Getting started\n\n## Install\n\n## Uninstall\n\n## Install\n');
  assert.deepEqual(anchorCandidates('', h).map((c) => c.value), ['#getting-started', '#install', '#uninstall', '#install-1']);
  assert.deepEqual(anchorCandidates('inst', h).map((c) => c.value), ['#install', '#install-1', '#uninstall']);
  assert.deepEqual(anchorCandidates('STARTED', h).map((c) => c.value), ['#getting-started']);
});

test('suggest: paths, this file’s anchors, and another file’s when known', () => {
  const doc = '# Intro\n\n## Usage\n\nSee [x](';
  const s = suggest(doc, doc.length, { docPath: 'docs/guide.md', entries: TREE });
  assert.deepEqual(labels(s.items), ['images/', 'guide.md', 'my notes (old).md', 'setup.md', '../']);
  assert.equal(s.start, doc.length);
  const a = `${doc}#us`;
  assert.deepEqual(suggest(a, a.length, { docPath: 'docs/guide.md', entries: TREE }).items.map((i) => i.value), ['#usage']);
  const self = `${doc}guide.md#`;
  assert.deepEqual(suggest(self, self.length, { docPath: 'docs/guide.md', entries: TREE }).items.map((i) => i.value),
    ['guide.md#intro', 'guide.md#usage']);
  const other = `${doc}setup.md#`;
  assert.equal(suggest(other, other.length, { docPath: 'docs/guide.md', entries: TREE }), null);
  const headingsOf = (p) => (p === 'docs/setup.md' ? headingAnchors('# Requirements\n') : null);
  assert.deepEqual(suggest(other, other.length, { docPath: 'docs/guide.md', entries: TREE, headingsOf }).items.map((i) => i.value),
    ['setup.md#requirements']);
  // not for URLs, nor when what is typed is already all there is
  const url = `${doc}https://ex`;
  assert.equal(suggest(url, url.length, { docPath: 'docs/guide.md', entries: TREE }), null);
  const done = `${doc}setup.md`;
  assert.equal(suggest(done, done.length, { docPath: 'docs/guide.md', entries: TREE }), null);
  // the scratchpad: anchors only
  const scratch = '# A\n\n[x](#';
  assert.deepEqual(suggest(scratch, scratch.length).items.map((i) => i.value), ['#a']);
  assert.equal(suggest('[x](', 4), null);
});

test('a large document is read in linear time', () => {
  const part = '## Section\n\nText with [a link](docs/setup.md) and ![an image](docs/images/shot.png).\n\n';
  const text = part.repeat(5000);
  assert.equal(brokenLinks(text, 'README.md', TREE).length, 0);
  assert.equal(analyze(text).headings.at(-1).slug, 'section-4999');
  assertLinear('brokenLinks', (n) => { const s = part.repeat(n); return [() => brokenLinks(s, 'README.md', TREE), s]; },
    { n: 5000, fast: 6 });
});
