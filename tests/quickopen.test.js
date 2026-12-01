// The quick switcher (quickopen.js): fuzzy matching, ranking, the outline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery, fuzzyMatch, highlightHtml, rankFiles, outline, filterHeadings } from '../src/quickopen.js';

const picked = (target, r) => r.positions.map((p) => target[p]).join('');

test('the query: files, or headings after # or @', () => {
  assert.deepEqual(parseQuery('read'), { mode: 'file', text: 'read' });
  assert.deepEqual(parseQuery('  docs/x '), { mode: 'file', text: 'docs/x' });
  assert.deepEqual(parseQuery('#'), { mode: 'heading', text: '' });
  assert.deepEqual(parseQuery('# Inst'), { mode: 'heading', text: 'Inst' });
  assert.deepEqual(parseQuery('@setup'), { mode: 'heading', text: 'setup' });
  assert.deepEqual(parseQuery(''), { mode: 'file', text: '' });
});

test('a subsequence matches, ignoring case and spaces; anything else does not', () => {
  assert.equal(fuzzyMatch('xyz', 'README.md'), null);
  assert.equal(fuzzyMatch('rdmea', 'README.md'), null); // out of order
  assert.equal(fuzzyMatch('toolong', 'a.md'), null);
  const r = fuzzyMatch('rdm', 'README.md');
  assert.equal(picked('README.md', r).toLowerCase(), 'rdm');
  assert.deepEqual(fuzzyMatch('', 'x').positions, []);
  assert.equal(picked('docs/setup.md', fuzzyMatch('docs set', 'docs/setup.md')), 'docsset');
  // positions ascend and are within the target
  const t = 'src/components/quick-open/QuickOpen.tsx';
  const q = fuzzyMatch('qop', t);
  assert.deepEqual([...q.positions].sort((a, b) => a - b), q.positions);
  assert.ok(q.positions.every((p) => p >= 0 && p < t.length));
});

test('the best alignment: word starts, runs and the base name', () => {
  // the 's' and 'u' of 'setup', not the 's' of 'docs' and the 'u' of 'guide'
  assert.equal(picked('docs/setup.md', fuzzyMatch('setup', 'docs/setup.md')), 'setup');
  assert.deepEqual(fuzzyMatch('setup', 'docs/setup.md').positions, [5, 6, 7, 8, 9]);
  // word starts: g(it)h(ub) → the start of each word
  assert.deepEqual(fuzzyMatch('wf', '.github/workflows/pages.yml').positions, [8, 12]); // w at a segment start
  // an extension is a weaker start than a run: R-D-M of README, not the m of .md
  assert.deepEqual(fuzzyMatch('rdm', 'README.md').positions, [0, 3, 4]);
  assert.deepEqual(fuzzyMatch('gp', 'go/pkg/gopher.go').positions, [0, 3]);
  // camelCase humps
  assert.deepEqual(fuzzyMatch('qo', 'QuickOpen.tsx').positions, [0, 5]);
});

test('ranking: base names, segment starts and contiguous runs beat scattered letters', () => {
  const paths = ['docs/setup.md', 'src/settings/upload.js', 'README.md', 'scripts/test-up.sh', 'setup.py'];
  const top = (q) => rankFiles(q, paths).map((h) => h.path);
  assert.deepEqual(top('setup').slice(0, 2).sort(), ['docs/setup.md', 'setup.py']);
  assert.equal(top('readme')[0], 'README.md');
  assert.equal(top('dsetup')[0], 'docs/setup.md');
  assert.equal(top('upl')[0], 'src/settings/upload.js');
  assert.equal(top('qq').length, 0);
  // a file named exactly what was typed comes first, even deep down
  const deep = ['a/b/c/d/index.md', 'index-of-all-things.md', 'docs/indexer.md'];
  assert.equal(rankFiles('index', deep)[0].path, 'a/b/c/d/index.md');
});

test('recent files: first for an empty query, a bonus otherwise; the open file last', () => {
  const paths = ['a.md', 'b.md', 'c.md', 'docs/guide.md', 'docs/glossary.md'];
  const recent = ['docs/glossary.md', 'c.md', 'gone.md'];
  const empty = rankFiles('', paths, { recent, current: 'a.md' });
  assert.deepEqual(empty.map((h) => h.path), ['docs/glossary.md', 'c.md', 'b.md', 'docs/guide.md', 'a.md']);
  assert.deepEqual(empty.map((h) => h.recent), [true, true, false, false, false]);
  // 'g' matches both docs at a word start; the recent one wins
  assert.equal(rankFiles('g', paths, { recent })[0].path, 'docs/glossary.md');
  assert.equal(rankFiles('g', paths, { recent: ['docs/guide.md'] })[0].path, 'docs/guide.md');
  // a bonus, not a trump card: a far better match still wins
  assert.equal(rankFiles('guide', paths, { recent })[0].path, 'docs/guide.md');
  assert.equal(rankFiles('', paths, { limit: 2 }).length, 2);
  // the same path twice is listed once
  assert.equal(rankFiles('a', ['a.md', 'a.md']).length, 1);
});

test('Markdown files win a tie', () => {
  const md = (p) => p.endsWith('.md');
  assert.equal(rankFiles('notes', ['notes.txt', 'notes.md'], { isMarkdown: md })[0].path, 'notes.md');
});

test('highlighting escapes everything and marks runs', () => {
  assert.equal(highlightHtml('a<b>&c', [1, 2, 5]), 'a<mark>&lt;b</mark>&gt;&amp;<mark>c</mark>');
  assert.equal(highlightHtml('"x"', []), '&quot;x&quot;');
  assert.equal(highlightHtml('abc', [0, 1, 2]), '<mark>abc</mark>');
  // a part of the matched path: positions shifted by the offset, those outside dropped
  assert.equal(highlightHtml('setup.md', [1, 5, 12], 5), '<mark>s</mark>etup.m<mark>d</mark>');
  const t = '<img src=x onerror=alert(1)>';
  const html = highlightHtml(t, fuzzyMatch('img', t).positions);
  assert.ok(!html.includes('<img'));
});

test('the outline: headings with their lines, none from code or front matter', () => {
  const text = [
    '---', // 0
    'title: # not a heading',
    '---',
    '# Title', // 3
    '',
    '```sh', // 5
    '# a comment, not a heading',
    '```',
    '',
    'Setext *heading*', // 9
    '----------------',
    '',
    '### Deep &amp; `code`', // 12
    '',
    '    # indented code',
    '',
    '> ## In a quote', // 16
  ].join('\n');
  const h = outline(text);
  assert.deepEqual(h.map((x) => [x.text, x.level, x.line]), [
    ['Title', 1, 3],
    ['Setext heading', 2, 9],
    ['Deep & code', 3, 12],
    ['In a quote', 2, 16],
  ]);
  assert.deepEqual(outline('no headings here\n\n```\n# x\n```\n'), []);
});

test('filtering the outline keeps the document order and points at the best match', () => {
  const h = outline('# Install\n\n## Usage\n\n## Installing on Windows\n\n### Uninstall\n');
  const all = filterHeadings('', h);
  assert.equal(all.items.length, 4);
  assert.equal(all.best, 0);
  const r = filterHeadings('inst', h);
  assert.deepEqual(r.items.map((x) => x.text), ['Install', 'Installing on Windows', 'Uninstall']);
  assert.equal(r.items[r.best].text, 'Install');
  assert.equal(picked('Installing on Windows', filterHeadings('win', h).items[0]), 'Win');
  assert.deepEqual(filterHeadings('zzz', h), { items: [], best: -1 });
});
