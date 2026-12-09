// The quick switcher (quickopen.js): fuzzy matching, ranking, the outline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuery, fuzzyMatch, highlightHtml, highlightParts, rankFiles, filterPaths, outline, filterHeadings } from '../src/quickopen.js';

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

test('an emoji in the query matches; case is ignored in a path with İ (#129)', () => {
  assert.equal(picked('notes/😀 party.md', fuzzyMatch('😀', 'notes/😀 party.md')), '😀');
  assert.equal(picked('notes/😀 party.md', fuzzyMatch('😀p', 'notes/😀 party.md')), '😀p');
  assert.equal(fuzzyMatch('😀', 'notes/😃.md'), null, 'not one with the same high surrogate');
  assert.deepEqual(filterHeadings('🎉', outline('# Intro\n\n## Launch 🎉\n')).items.map((x) => x.text), ['Launch 🎉']);
  const p = 'docs/İstanbul/README.md';
  assert.equal(picked(p, fuzzyMatch('readme', p)), 'README');
  assert.equal(picked(p, fuzzyMatch('DocsREAD', p)), 'docsREAD');
  assert.equal(picked(p, fuzzyMatch('stanbul', p)), 'stanbul');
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

// --- #124: fast on a large tree, and the same answers as the plain way

/** fuzzyMatch as it was before #124: the whole table, allocated afresh. The reference. */
function fullTableMatch(query, target) {
  const SEP = /[-_ ()[\]]/;
  const lowerCh = (c) => c !== c.toUpperCase() && c === c.toLowerCase();
  const upperCh = (c) => c !== c.toLowerCase() && c === c.toUpperCase();
  const startBonus = (t, j) => {
    if (j === 0) return 10;
    const p = t[j - 1];
    if (p === '/') return 9;
    if (SEP.test(p)) return 7;
    if (p === '.') return 4;
    if (lowerCh(p) && upperCh(t[j])) return 6;
    if (!/[\p{L}\p{N}]/u.test(p)) return 5;
    return 0;
  };
  // (lower case character by character where the whole would change length: İ is two)
  const fold = (x) => (x.toLowerCase().length === x.length ? x.toLowerCase() : [...x].map((c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join(''));
  const q = fold(String(query).replace(/\s+/g, '')).split('');
  const t = String(target);
  if (!q.length) return { score: 0, positions: [] };
  const lower = fold(t);
  const n = lower.length;
  const m = q.length;
  if (m > n) return null;
  const base = t.lastIndexOf('/') + 1;
  const NEG = -Infinity;
  const s = new Float64Array(m * n).fill(NEG);
  const from = new Int32Array(m * n).fill(-1);
  for (let i = 0; i < m; i++) {
    let best = NEG;
    let bestK = -1;
    for (let j = i; j < n; j++) {
      if (i > 0 && j >= 2) {
        const v = s[(i - 1) * n + j - 2];
        if (v !== NEG && v + 0.25 * (j - 2) > best) {
          best = v + 0.25 * (j - 2);
          bestK = j - 2;
        }
      }
      if (lower[j] !== q[i]) continue;
      const start = startBonus(t, j);
      const inName = j >= base ? 2 : 0;
      if (i === 0) {
        s[j] = start + inName - 0.03 * j;
        continue;
      }
      let v = NEG;
      let k = -1;
      const prev = s[(i - 1) * n + j - 1];
      if (prev !== NEG) {
        v = prev + Math.max(6, start) + inName;
        k = j - 1;
      }
      if (best !== NEG && best - 0.25 * (j - 1) + (start + inName) > v) {
        v = best - 0.25 * (j - 1) + (start + inName);
        k = bestK;
      }
      s[i * n + j] = v;
      from[i * n + j] = k;
    }
  }
  let end = -1;
  let score = NEG;
  for (let j = m - 1; j < n; j++) {
    if (s[(m - 1) * n + j] > score) {
      score = s[(m - 1) * n + j];
      end = j;
    }
  }
  if (end < 0) return null;
  const positions = new Array(m);
  for (let i = m - 1, j = end; i >= 0; j = from[i * n + j], i--) positions[i] = j;
  const name = lower.slice(base);
  if (name === q.join('') || name.replace(/\.[^.]*$/, '') === q.join('')) score += 20;
  return { score: score - 0.01 * n, positions };
}

/** `count` paths of a made-up tree, the same each run. */
function madeUpPaths(count, seed = 7) {
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
  const dirs = ['src', 'components', 'utils', 'docs', 'api', 'test-data', 'my_dir', 'Lib', 'a', 'ss'];
  const names = ['Button', 'useFetch', 'README', 'index', 'quick_open', 'render-job', 'sss', 'aaa', 'İstanbul', 'Straße', 'x (1)', '😀emoji'];
  const exts = ['.md', '.tsx', '.js', '', '.test.js', '.markdown'];
  return Array.from({ length: count }, () => [...Array.from({ length: rnd(5) }, () => dirs[rnd(dirs.length)]),
    `${names[rnd(names.length)]}${rnd(3) ? rnd(100) : ''}${exts[rnd(exts.length)]}`].join('/'));
}

test('the windowed match finds what the whole table does: the same score and positions (#124)', () => {
  const paths = madeUpPaths(3000);
  const queries = ['s', 'ss', 'sss', 'src', 'srcb', 'a', 'aa', 'aaa a', 'readme', 'rdm', 'usefetch', 'comp/but', 'qop', 'rj',
    'md', 'x1', 'ist', 'straße', '😀', 'e', 'dd', 'test', 'tt', 'jsjs', 'ssss', 's/s/s', 'button.md', 'xyz', '.'];
  let compared = 0;
  for (const q of queries) {
    for (const p of paths) {
      const want = fullTableMatch(q, p);
      if (want) compared++;
      assert.deepEqual(fuzzyMatch(q, p), want, `${q} in ${p}`);
    }
  }
  assert.ok(compared > 10000, `${compared} matches compared`);
});

test('a large tree is ranked as by scoring and sorting every match, quickly (#124)', () => {
  const paths = madeUpPaths(50000, 11);
  const recent = paths.slice(0, 30);
  const isMarkdown = (p) => /\.(md|markdown)$/.test(p);
  // the plain way: every match scored and sorted
  const plain = (query, limit = 100) => [...new Set(paths)].map((path) => {
    const r = fullTableMatch(query, path);
    if (!r) return null;
    const i = recent.indexOf(path);
    const score = r.score + (i >= 0 ? Math.max(2, 12 - i) : 0) + (isMarkdown(path) ? 1 : 0) - (path === paths[3] ? 3 : 0);
    return { path, positions: r.positions, recent: i >= 0, score };
  }).filter(Boolean)
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, limit).map(({ path, positions, recent: rec }) => ({ path, positions, recent: rec }));
  const opts = { recent, current: paths[3], isMarkdown };
  for (const q of ['s', 'sr', 'src', 'srcbu', 'a', 'md', 'readme', 'x', 'zz', 'ss ss']) assert.deepEqual(rankFiles(q, paths, opts), plain(q), q);
  assert.deepEqual(rankFiles('s', paths, { ...opts, limit: 7 }), plain('s', 7));
  // a keystroke that matches nearly every path: faster than the plain way (the best of a few
  // runs each, taking turns, so that a busy machine slows both alike; about 2× here, and a
  // shared CI machine has measured 1.8×, so the margin asked for is smaller)
  const best = [Infinity, Infinity];
  for (let run = 0; run < 5; run++) {
    [() => rankFiles('s', paths, opts), () => plain('s')].forEach((f, i) => {
      const t = performance.now();
      f();
      best[i] = Math.min(best[i], performance.now() - t);
    });
  }
  assert.ok(best[0] * 1.3 < best[1], `${best[0].toFixed(0)} ms for one keystroke over 50,000 paths, the plain way ${best[1].toFixed(0)} ms`);
});

test('the file list\'s filter: fuzzy, the best first, at most so many, and how many in all (#130)', () => {
  const paths = ['docs/guide.md', 'README.md', 'src/ui/guard.js', 'go/u/i/d/e.txt', 'notes.md'];
  const { hits, total } = filterPaths('guide', paths);
  assert.equal(total, 2);
  assert.deepEqual(hits.map((h) => h.path), ['docs/guide.md', 'go/u/i/d/e.txt']);
  assert.deepEqual(hits[0], { path: 'docs/guide.md', positions: [5, 6, 7, 8, 9] });
  // case and spaces in the query are ignored, as Ctrl+P ignores them
  assert.deepEqual(filterPaths('Read Me', paths).hits.map((h) => h.path), ['README.md']);
  assert.deepEqual(filterPaths('zzz', paths), { hits: [], total: 0 });
  // a limit: the best of all, and the count of all
  const many = Array.from({ length: 2000 }, (_, i) => `dir${i % 7}/file${i}.md`);
  const some = filterPaths('fi', many, 10);
  assert.equal(some.total, 2000);
  assert.equal(some.hits.length, 10);
  assert.deepEqual(some.hits, rankFiles('fi', many, { limit: 10 }).map(({ path, positions }) => ({ path, positions })));
});

test('a large tree is filtered quickly (#130)', () => {
  const paths = madeUpPaths(50000, 13);
  // (the best of a few runs: a busy machine)
  let best = Infinity;
  for (let run = 0; run < 4; run++) {
    const t = performance.now();
    filterPaths('s', paths, 500);
    filterPaths('srcui', paths, 500);
    best = Math.min(best, performance.now() - t);
  }
  assert.ok(best < 400, `${best.toFixed(0)} ms for two keystrokes over 50,000 paths`);
});

test('highlighted parts: runs of matched characters and the rest, as plain text', () => {
  assert.deepEqual(highlightParts('a<b>&c', [1, 2, 5]), [
    { text: 'a', hit: false }, { text: '<b', hit: true }, { text: '>&', hit: false }, { text: 'c', hit: true },
  ]);
  assert.deepEqual(highlightParts('abc', []), [{ text: 'abc', hit: false }]);
  assert.deepEqual(highlightParts('abc', [0, 1, 2]), [{ text: 'abc', hit: true }]);
  assert.deepEqual(highlightParts('', [0]), []);
  assert.deepEqual(highlightParts('setup.md', [1, 5, 12], 5), [{ text: 's', hit: true }, { text: 'etup.m', hit: false }, { text: 'd', hit: true }]);
});
