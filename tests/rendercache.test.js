// Rendering again, in part (#132): a long document's sections and a deck's frames rendered
// last time are taken from a BlockCache, and the HTML must be exactly what rendering the whole
// text gives. Random edits of real and made-up documents, and the cases where a part's HTML
// depends on what came before it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { renderMarkdown, BlockCache } from '../src/markdown.js';
import { renderDeck } from '../src/jimbeamer.js';
import { renderJob, splitBlocks, loadJimbeamer } from '../src/renderjob.js';
import { bigReadme, bigDeck, bigMaths } from './bigdocs.js';

await loadJimbeamer(); // (on the page, loaded when a deck is first rendered)

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const fidelity = (ext) => readdirSync(new URL('./fidelity/', import.meta.url), { recursive: true })
  .filter((f) => f.endsWith(ext)).map((f) => read(`tests/fidelity/${f}`));

/** Counts the parts taken from caches and those rendered, while `f` runs. */
function counting(f) {
  const get = BlockCache.prototype.get;
  const n = { hits: 0, misses: 0 };
  BlockCache.prototype.get = function (k) {
    const e = get.call(this, k);
    n[e ? 'hits' : 'misses']++;
    return e;
  };
  try {
    f();
  } finally {
    BlockCache.prototype.get = get;
  }
  return n;
}

/** Renders `texts` one after another with one cache, each checked against rendering it whole. */
function sameAsWhole(render, texts, what) {
  const cache = new BlockCache();
  texts.forEach((t, i) => assert.equal(render(t, cache), render(t, null), `${what}: text ${i}\n${t.slice(0, 2000)}`));
}

const md = (t, cache) => renderMarkdown(t, cache ? { cache } : {});
const deck = (t, cache) => renderDeck(t, {}, cache);

/** A seeded generator of random edits: the same every run. */
function editor(seed, snippets, headings) {
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pick = (a) => a[rnd(a.length)];
  return {
    rnd, pick,
    synth: (n) => Array.from({ length: n }, () => pick(snippets)).join('\n'),
    edit(t) {
      const lines = t.split('\n');
      const at = rnd(lines.length + 1);
      const l = rnd(lines.length);
      switch (rnd(7)) {
        case 0: { const s = lines[l]; const c = rnd(s.length + 1); lines[l] = s.slice(0, c) + pick(['x', ' ', '#', '`', '<', '[^a]', '$', '\\', '-', '{', '}']) + s.slice(c); break; }
        case 1: case 2: lines.splice(at, 0, ...pick(snippets).split('\n')); break;
        case 3: lines.splice(at, 1 + rnd(3)); break;
        case 4: lines.splice(at, 0, ''); break;
        case 5: lines[l] = lines[l].slice(1); break;
        default: lines.splice(at, 0, '', pick(headings), '');
      }
      return lines.join('\n');
    },
  };
}

// ---------------------------------------------------------------- Markdown

const MD_SNIPPETS = ['# Usage', '## Usage', 'text[^1] more', '[^1]: a note', '[^2]: another\n    continued', 'see [ref] and [x][ref]', '[ref]: https://example.com',
  '```', '```sh', '~~~', '<!--', '-->', '<pre>', '</pre>', '<details>', '</details>', '$$', '$\\newcommand{\\R}{\\mathbb{R}}\\R$', '$\\R^2$', '$$\n\\def\\x{y}\n$$',
  '- item', '1. one', '    indented code', '> quote', '| a | b |\n|---|---|\n| 1 | 2 |', '', '', 'para', '#', '- [ ] task', 'Title\n===', '---', '<?php', '?>',
  '<![CDATA[', ']]>', '<!X', '* * *', '\t# tab', '   # three', '[^1]', '[^2]', '# Cost $$', '$$ x', 'y $$', '<div>\n# h', '- a\n\n# h', '> q\n# h',
  '1. x\n\n   ```\n\n# c\n   ```', '<pre>\n\n# in pre\n</pre>', '<!--\n\n# c\n-->', '```sh\n\n# a comment\n\nnpm i\n```', '$$\na\n# h\nb $$', '$$\na\n\n# b $$'];

test('a long document rendered a section at a time, from a cache, is what rendering it whole gives: random edits', () => {
  const e = editor(132, MD_SNIPPETS, ['# Usage', '## Copy 1', '# New', '### Notes']);
  const corpora = [bigReadme(250), bigMaths(120), read('README.md'), ...fidelity('.md')];
  let n = 0;
  for (let run = 0; run < 18; run++) {
    let t = run % 3 === 2 ? e.synth(60) : corpora[run % corpora.length];
    const texts = [];
    for (let step = 0; step < 10; step++) texts.push(t = e.edit(t));
    const c = counting(() => sameAsWhole(md, texts, `run ${run}`));
    n += c.hits;
  }
  assert.ok(n > 300, `only ${n} sections were taken from the cache`);
});

test('what a section leaves for those after it: heading ids, footnote numbers and references, maths macros', () => {
  const doc = (s) => s.join('\n\n');
  const texts = [
    doc(['# Usage', 'text[^a]', '# Usage', 'more[^b] and[^a]', '# Usage', '$\\newcommand{\\R}{\\mathbb{R}}\\R$', '# Later', '$\\R$ again[^a]', '[^a]: A.', '[^b]: B.']),
    // the first heading renamed: the second is "usage" now, not "usage-1"
    doc(['# Use', 'text[^a]', '# Usage', 'more[^b] and[^a]', '# Usage', '$\\newcommand{\\R}{\\mathbb{R}}\\R$', '# Later', '$\\R$ again[^a]', '[^a]: A.', '[^b]: B.']),
    // a reference taken out: the numbers after it change, and the backreferences
    doc(['# Use', 'text', '# Usage', 'more[^b] and[^a]', '# Usage', '$\\newcommand{\\R}{\\mathbb{R}}\\R$', '# Later', '$\\R$ again[^a]', '[^a]: A.', '[^b]: B.']),
    // the macro changed: the later section uses the new one
    doc(['# Use', 'text', '# Usage', 'more[^b] and[^a]', '# Usage', '$\\newcommand{\\R}{\\mathbf{R}}\\R$', '# Later', '$\\R$ again[^a]', '[^a]: A.', '[^b]: B.']),
    // a definition changed (the whole document's): nothing is taken
    doc(['# Use', 'text', '# Usage', 'more[^b] and[^a]', '# Usage', '$\\newcommand{\\R}{\\mathbf{R}}\\R$', '# Later', '$\\R$ again[^a]', '[^a]: A!', '[^b]: B.']),
    // lines added above: the sections below move, and keep
    doc(['Above.', '# Use', 'text', '# Usage', 'more[^b] and[^a]', '# Usage', '$\\newcommand{\\R}{\\mathbf{R}}\\R$', '# Later', '$\\R$ again[^a]', '[^a]: A!', '[^b]: B.']),
  ];
  // only the section after the macro's edited: the macro's comes from the cache, and is made
  texts.push(texts.at(-1).replace('$\\R$ again', '$\\R$ and again'));
  sameAsWhole(md, texts, 'state');
  // the heading in a fence is not a section's start; one after it is
  sameAsWhole(md, ['# A\n\n```sh\n\n# install\n\nnpm i\n```\n\n# B\n\ntext\n', '# A\n\n```sh\n\n# install\n\nnpm ci\n```\n\n# B\n\ntext!\n',
    '# A\n\n```sh\n\n# install\n\nnpm ci\n\n# B\n\ntext!\n', '# A\n\n<pre>\n\n# in pre\n</pre>\n\n# B\n'], 'fences');
  // what a section did before it was found to go on over the heading is undone: a footnote's
  // reference counted twice would give its next reference another id
  sameAsWhole(md, ['text[^1] more\n<pre>\n\n# in pre\n</pre>\n\nand[^1]\n\n[^1]: a note\n'], 'undone');
  // a heading not after a blank line is no section's start: what goes on over it (displayed
  // maths up to its closing $$) is read whole
  sameAsWhole(md, ['# A\n\n$$\na\n# h\nb $$\n\n# B\n', '# A\n\n$$\na\n# h\nb $$\n\n# B!\n'], 'no blank line');
});

test('an edit renders only the sections it touched', () => {
  const t = bigReadme(3000);
  const cache = new BlockCache();
  md(t, cache);
  const at = t.indexOf('\n\n', t.length >> 1) + 1;
  const edited = t.slice(0, at) + 'A new paragraph.\n\n' + t.slice(at);
  const c = counting(() => assert.equal(md(edited, cache), md(edited, null)));
  assert.ok(c.misses <= 2 && c.hits > 30, JSON.stringify(c));
});

// ---------------------------------------------------------------- decks

const DECK_SNIPPETS = ['# Frame', '# Frame', '## Sub', '# Results {.fragile}', '# Plain {.plain}', '# S {.section}', '# T {#lab .t}', '---', '===\ntitle: Block\nsection: Sec\n---',
  '\\newcommand{\\R}{\\mathbb{R}}', '\\gdef\\G{g}', '\\def\\x{y}', '$\\R + \\G + \\x$', '\\renewcommand{\\R}{X}', '@preamble\n\\newcommand{\\P}{p}\n@end', '$\\P$',
  'text[^a] here', '[^a]: the note', '[^b]: other\n    more', 'and[^b]', '@theorem{T}\nx\n@end', '@definition\ny\n@end', '\\begin{equation}a=b\\end{equation}',
  '$$x$$', '\\begin{align}a&=b\\\\c&=d\\end{align}', '![alt](p.png)', '@columns\n@column 0.5\na\n@column 0.5\nb\n@end', '@block{B}\nz\n@end', '- a\n- b', '1. x',
  '```\ncode\n```', '\\pause', '@only<2>\nx\n@end', '@if title\nt\n@else\nf\n@end', '% comment', '<!-- c -->', '<!--\n\n# x\n-->', '', '', 'para', '==hl==', '\\alert{a}',
  '@note\nn\n@end', '| a | b |\n|---|---|\n| 1 | 2 |', '(a) one\n(b) two', '# Frame $\\R$', '# T[^a]', 'Setext\n---', '\\newcommand{\\bad}{\\bad}', '$\\bad$', '#', '# ![alt](p.png)', '@block{![i](q.png)}\nz\n@end'];
const HEADS = ['---\ntitle: T\nauthor: A\ntheme: Madrid\n---\n', '---\ntitle: T\ntheme: Warsaw\ntoc: true\n---\n', '---\ntitle: T\ntheme: Berlin\nheader-includes: \\newcommand{\\H}{h}\n---\n',
  '', '---\ntitle: T\nsection-titles: false\ntheme: metropolis\n---\n', '---\ndocumentclass: article\ntitle: D\n---\n'];

test('a deck rendered a frame at a time, from a cache, is what rendering it whole gives: random edits', () => {
  const e = editor(7, DECK_SNIPPETS, ['# New', '# Frame', '## S']);
  const corpora = [bigDeck(25), ...fidelity('.jimd')];
  let n = 0;
  for (let run = 0; run < 16; run++) {
    let t = run % 2 ? e.pick(HEADS) + e.synth(45) : corpora[run % corpora.length];
    const texts = [];
    for (let step = 0; step < 10; step++) texts.push(t = e.edit(t));
    n += counting(() => sameAsWhole(deck, texts, `run ${run}`)).hits;
  }
  assert.ok(n > 150, `only ${n} frames were taken from the cache`);
});

test('what a frame leaves for those after it: macros (global ones, the preamble), footnote and theorem numbers', () => {
  const head = '---\ntitle: T\ntheme: Madrid\n---\n\n';
  const frames = (...f) => head + f.join('\n\n');
  sameAsWhole(deck, [
    frames('# A\n\n\\gdef\\G{one}\n\n$\\G$', '# B\n\n$\\G$ x[^a]', '# C\n\n@theorem{T}\nt\n@end', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'),
    // (only B edited: A's global macro comes from the cache, and is defined)
    frames('# A\n\n\\gdef\\G{one}\n\n$\\G$', '# B\n\n$\\G$ and x[^a]', '# C\n\n@theorem{T}\nt\n@end', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'),
    frames('# A\n\n\\gdef\\G{two}\n\n$\\G$', '# B\n\n$\\G$ x[^a]', '# C\n\n@theorem{T}\nt\n@end', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'),
    frames('# A\n\n$\\G$', '# B\n\n$\\G$ x', '# C\n\n@theorem{T}\nt\n@end', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'),
    frames('# A\n\n$\\G$', '# B\n\n$\\G$ x', '# C\n\nno theorem', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'),
    `---\ntitle: T\ntheme: Madrid\nheader-includes: \\newcommand{\\G}{pre}\n---\n\n${['# A\n\n$\\G$', '# B\n\n$\\G$ x', '# C\n\nno theorem', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'].join('\n\n')}`,
    frames('@preamble\n\\newcommand{\\G}{pre2}\n@end', '# A\n\n$\\G$', '# B\n\n$\\G$ x', '# C\n\nno theorem', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'),
    frames('# New', '# A\n\n$\\G$', '# B\n\n$\\G$ x', '# C\n\nno theorem', '# D\n\n@theorem\nu\n@end y[^a]', '[^a]: note'),
  ], 'state');
});

test('an edit renders only the frames it touched', () => {
  const t = bigDeck(100);
  const cache = new BlockCache();
  deck(t, cache);
  const at = t.indexOf('- point 50,');
  const edited = t.slice(0, at) + '- typed\n' + t.slice(at);
  const c = counting(() => assert.equal(deck(edited, cache), deck(edited, null)));
  assert.ok(c.misses === 1 && c.hits >= 99, JSON.stringify(c));
});

test('a job of a document keeps its parts for its next job; the HTML is the same', () => {
  for (const [kind, text] of [['local', bigReadme(1500)], ['jimbeamer', bigDeck(30)]]) {
    const doc = `test ${kind}`;
    const first = renderJob({ kind, text, doc });
    assert.equal(first.html, renderJob({ kind, text }).html);
    const edited = text.replace('Frame 7', 'Frame seven').replace('# Copy 3', '# Copy three');
    const c = counting(() => assert.equal(renderJob({ kind, text: edited, doc }).html, renderJob({ kind, text: edited }).html));
    assert.ok(c.hits > 10, `${kind}: ${JSON.stringify(c)}`);
  }
});

test('the HTML cut into blocks from where the last HTML was cut is what cutting it afresh gives', () => {
  const e = editor(11, [...MD_SNIPPETS, ...DECK_SNIPPETS, '<div>', '</div>', '<span>', '<b>a</p>', '<!-- open', 'x <p>a</p>', '<svg><path/></svg>'], ['# New', '## S']);
  let again = 0;
  for (let run = 0; run < 24; run++) {
    const jb = run % 2 === 1;
    let t = jb ? (run % 4 === 1 ? bigDeck(12) : e.pick(HEADS) + e.synth(30)) : run % 4 === 0 ? bigReadme(200) : e.synth(50);
    let before = null;
    for (let step = 0; step < 12; step++) {
      t = e.edit(t);
      const html = jb ? renderDeck(t) : renderMarkdown(t);
      const fresh = splitBlocks(html);
      assert.deepEqual(splitBlocks(html, before), fresh, `run ${run}, step ${step}`);
      if (before && fresh) again++;
      before = fresh;
    }
  }
  assert.ok(again > 100, `${again}`);
  // made-up HTML: what is around the blocks changes, a block is left open, one block is left
  const b = splitBlocks('<div class="w"><p>a</p><p>b</p><p>c</p></div>');
  for (const html of ['<div class="v"><p>a</p><p>b</p><p>c</p></div>', '<div class="w"><p>a</p><div><p>b</p><p>c</p></div>', '<div class="w"><p>a</p></div>',
    '<div class="w"><p>a</p> text <p>c</p></div>', '<div class="w">x<p>a</p><p>b</p><p>c</p></div>', '<div class="w"><p>a</p><p>b</p><p>c</p><!-- x</div>',
    '<p>a</p><p>b</p>', '<div class="w"><p>a</p><p>B</p><p>c</p></div>', '<div class="w"><p>a</p><p>c</p></div>', '<div class="w"><p>a</p><p>b</p><p>b</p><p>c</p></div>',
    '<div class="w"><div><p>x</p><p>y</p></div></div>']) {
    assert.deepEqual(splitBlocks(html, b), splitBlocks(html), html);
  }
});
