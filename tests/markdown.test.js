import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, sanitizeHtml, sanitizeGithubHtml, slugify, isExternalLink, escapeHtml } from '../src/markdown.js';
import { texToMathML } from '../src/texmath.js';
import { toggleTask } from '../src/edit.js';
import { assertLinear } from './timing.js';

test('links to other sites open in a new tab, protocol-relative ones too (#32)', () => {
  // `//host` used to replace the editor in its own tab
  assert.equal(renderMarkdown('[a](//evil.example/login) [b](https://x.y)'),
    '<p data-line="0"><a href="//evil.example/login" rel="nofollow noopener" target="_blank">a</a> <a href="https://x.y" rel="nofollow noopener" target="_blank">b</a></p>');
  // raw and GitHub-rendered HTML get target and rel from src/ui/preview.js fixRelative, by the same test
  for (const href of ['//evil.example', '/\\evil.example', '\\\\evil.example', 'https://x.y', 'HTTP://x.y', 'http:x.y', ' //evil.example', '/\t/evil.example']) {
    assert.ok(isExternalLink(href), href);
  }
  for (const href of ['#x', '#repo=a/b&path=c.md', 'x.md', '/x.md', '../x.md', 'mailto:a@b.c', 'tel:1']) {
    assert.ok(!isExternalLink(href), href);
  }
});

// Compare without the data-line attributes, which only the page cares about.
const md = (s, o) => renderMarkdown(s, o).replace(/ data-line="\d+"/g, '').trim();

test('headings get GitHub anchors, de-duplicated', () => {
  assert.equal(md('# Hello *World*'),
    '<h1 id="user-content-hello-world"><a class="anchor" href="#hello-world" aria-hidden="true">#</a>Hello <em>World</em></h1>');
  const h = md('## A\n\n## A');
  assert.match(h, /id="user-content-a"/);
  assert.match(h, /id="user-content-a-1"/);
  assert.equal(slugify('What’s new in v2.0?'), 'whats-new-in-v20');
  assert.match(md('Title\n====='), /^<h1 id="user-content-title">/);
  assert.match(md('Sub\n---'), /^<h2 id="user-content-sub">/);
});

test('emphasis follows the CommonMark rules', () => {
  assert.equal(md('*a* **b** ***c*** _d_ __e__'),
    '<p><em>a</em> <strong>b</strong> <em><strong>c</strong></em> <em>d</em> <strong>e</strong></p>');
  assert.equal(md('snake_case_name and 2*3*4'), '<p>snake_case_name and 2<em>3</em>4</p>');
  assert.equal(md('*a **b** c*'), '<p><em>a <strong>b</strong> c</em></p>');
  assert.equal(md('**unclosed'), '<p>**unclosed</p>');
  assert.equal(md('~~gone~~ ~one~'), '<p><del>gone</del> <del>one</del></p>');
  assert.equal(md('\\*literal\\*'), '<p>*literal*</p>');
});

test('code spans and blocks keep their content verbatim', () => {
  assert.equal(md('`a <b> *c*`'), '<p><code>a &lt;b&gt; *c*</code></p>');
  assert.equal(md('`` a ` b ``'), '<p><code>a ` b</code></p>');
  assert.equal(md('```js\nif (a < b) **x**\n```'),
    '<pre lang="js"><code class="language-js"><span class="pl-k">if</span> (a &lt; b) **x**\n</code></pre>');
  assert.equal(md('```klingon\nif x\n```'), '<pre lang="klingon"><code class="language-klingon">if x\n</code></pre>');
  assert.equal(md('    indented\n    code'), '<pre><code>indented\ncode\n</code></pre>');
  assert.equal(md('~~~\n```\n~~~'), '<pre><code>```\n</code></pre>');
});

test('links, references, autolinks and images', () => {
  assert.equal(md('[a](http://x.org "T")'),
    '<p><a href="http://x.org" title="T" rel="nofollow noopener" target="_blank">a</a></p>');
  assert.equal(md('[a][r] [r]\n\n[r]: ./doc.md'), '<p><a href="./doc.md">a</a> <a href="./doc.md">r</a></p>');
  assert.equal(md('see https://example.com/x).'),
    '<p>see <a href="https://example.com/x" rel="nofollow noopener" target="_blank">https://example.com/x</a>).</p>');
  assert.equal(md('<https://a.b>'), '<p><a href="https://a.b" rel="nofollow noopener" target="_blank">https://a.b</a></p>');
  assert.equal(md('![alt *x*](p.png)'), '<p><img src="p.png" alt="alt x"></p>');
  assert.equal(md('[x](javascript:alert(1))'), '<p>x</p>');
  assert.equal(md('[not a link]'), '<p>[not a link]</p>');
  assert.equal(md('[a](<b c.md>)'), '<p><a href="b%20c.md">a</a></p>');
});

test('relative links and images are resolved by the caller', () => {
  const out = md('[n](other.md) ![i](img/a.png)', {
    resolveLink: (u) => `#path=${u}`,
    resolveImage: (u) => ({ src: `https://raw/${u}`, path: u }),
  });
  assert.equal(out, '<p><a href="#path=other.md">n</a> <img src="https://raw/img/a.png" alt="i" data-path="img/a.png"></p>');
});

test('lists: tight, loose, nested, ordered, tasks', () => {
  assert.equal(md('- a\n- b'), '<ul>\n<li>a</li>\n<li>b</li>\n</ul>');
  assert.equal(md('- a\n\n- b'), '<ul>\n<li><p>a</p></li>\n<li><p>b</p></li>\n</ul>');
  assert.equal(md('1. a\n   - b\n2. c'), '<ol>\n<li>a\n<ul>\n<li>b</li>\n</ul></li>\n<li>c</li>\n</ol>');
  assert.equal(md('3) x'), '<ol start="3">\n<li>x</li>\n</ol>');
  const t = renderMarkdown('- [ ] todo\n- [x] done');
  assert.match(t, /<input type="checkbox" class="task-list-item-checkbox" data-line="0" disabled> todo/);
  assert.match(t, /<input type="checkbox" class="task-list-item-checkbox" checked data-line="1" disabled> done/);
  assert.equal(md('- a\nlazy'), '<ul>\n<li>a\nlazy</li>\n</ul>');
  assert.equal(md('- a\n* b'), '<ul>\n<li>a</li>\n</ul>\n<ul>\n<li>b</li>\n</ul>');
  assert.equal(md('- ```\n  x\n\n  y\n  ```'), '<ul>\n<li><pre><code>x\n\ny\n</code></pre></li>\n</ul>');
});

test('block quotes and GitHub alerts', () => {
  assert.equal(md('> a\n> b'), '<blockquote>\n<p>a\nb</p>\n</blockquote>');
  assert.equal(md('> [!WARNING]\n> careful'),
    '<div class="alert alert-warning"><p class="alert-title">Warning</p>\n<p>careful</p></div>');
});

test('tables with alignment and escaped pipes', () => {
  assert.equal(md('| a | b |\n|:-|-:|\n| 1 | x\\|y |'),
    '<table>\n<thead>\n<tr><th align="left">a</th><th align="right">b</th></tr>\n</thead>\n<tbody>\n'
    + '<tr><td align="left">1</td><td align="right">x|y</td></tr>\n</tbody>\n</table>');
  assert.match(md('text\n| a |\n| - |'), /<p>text<\/p>\n<table>/);
});

test('footnotes, rules, breaks, entities, front matter', () => {
  const f = md('x[^n]\n\n[^n]: note');
  assert.match(f, /<sup><a href="#fn-1" id="user-content-fnref-1" class="footnote-ref">1<\/a><\/sup>/);
  assert.match(f, /<li id="user-content-fn-1"><p>note <a href="#fnref-1"/);
  assert.equal(md('***'), '<hr>');
  assert.equal(md('a  \nb\\\nc'), '<p>a<br>\nb<br>\nc</p>');
  assert.equal(md('&copy; &amp; & &bogus;'), '<p>© &amp; &amp; &amp;bogus;</p>');
  assert.match(renderMarkdown('---\ntitle: x\n---\n# T'), /^<pre class="front-matter" data-line="0"><code>title: x\n<\/code><\/pre>\n<h1 data-line="3"/);
});

test('raw HTML is kept but sanitised', () => {
  assert.equal(md('<details><summary>s</summary>\n\nbody\n\n</details>'),
    '<details><summary>s</summary>\n<p>body</p>\n</details>');
  assert.equal(sanitizeHtml('<img src=x onerror="alert(1)"><script>alert(2)</script>'), '<img src="x">');
  assert.equal(sanitizeHtml('<a href="javascript:x" title=t>k</a>'), '<a title="t">k</a>');
  assert.equal(sanitizeHtml('<iframe src="x"></iframe><b style="x">b</b>'), '<b>b</b>');
  assert.equal(sanitizeHtml('a < b > c'), 'a &lt; b &gt; c');
  assert.equal(md('a <kbd>Ctrl</kbd> <span onclick="x">s</span>'), '<p>a <kbd>Ctrl</kbd> <span>s</span></p>');
  assert.equal(md('<!-- hidden -->'), '');
});

test('top-level blocks carry their source line', () => {
  const out = renderMarkdown('# a\n\ntext\nmore\n\n- x\n- y\n\n```\ncode\n```');
  assert.deepEqual([...out.matchAll(/<(\w+) data-line="(\d+)"/g)].map((m) => `${m[1]}:${m[2]}`),
    ['h1:0', 'p:2', 'ul:5', 'li:5', 'li:6', 'pre:8']);
});

test('fenced code is coloured with GitHub\'s classes, unknown languages stay plain', () => {
  assert.equal(md('```Python\nx = "a" # c\n```'),
    '<pre lang="Python"><code class="language-Python">x = <span class="pl-s">&quot;a&quot;</span> <span class="pl-c"># c</span>\n</code></pre>');
  assert.equal(md('```\nconst x = 1\n```'), '<pre><code>const x = 1\n</code></pre>');
  assert.equal(md('    const x = 1'), '<pre><code>const x = 1\n</code></pre>');
  assert.equal(md('`const x`'), '<p><code>const x</code></p>');
});

test('a 5,000-line code block renders quickly', () => {
  const block = (n) => '```js\n' + Array.from({ length: n }, (_, i) => `  const v${i} = f("s${i}", ${i} * 2.5); // note ${i}`).join('\n') + '\n```';
  assert.equal((renderMarkdown(block(5000)).match(/<span class="pl-c">/g) || []).length, 5000);
  assertLinear('a code block', (n) => { const s = block(n); return [() => renderMarkdown(s), s]; }, { n: 5000, fast: 12 });
});

test('inline math follows GitHub\'s rules for what counts as a delimiter', () => {
  // set as MathML (texmath.js), the TeX in the tooltip
  const m = (tex) => `<span class="math math-inline" title="$${escapeHtml(tex)}$">${texToMathML(tex)}</span>`;
  assert.equal(md('Euler: $e^{i\\pi} + 1 = 0$.'), `<p>Euler: ${m('e^{i\\pi} + 1 = 0')}.</p>`);
  assert.match(md('Euler: $e^{i\\pi} + 1 = 0$.'), /<math><semantics><mrow><msup><mi>e<\/mi><mrow><mi>i<\/mi><mi>π<\/mi><\/mrow><\/msup><mo [^>]*>\+<\/mo><mn>1<\/mn><mo [^>]*>=<\/mo><mn>0<\/mn><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math>/);
  assert.equal(md('$$a$$ and $`b < c`$'), `<p>${m('a')} and ${m('b < c')}</p>`);
  assert.equal(md('$`a\\$b`$'), `<p>${m('a\\$b')}</p>`);
  // what stays prose
  assert.equal(md('It costs $5 and $10.'), '<p>It costs $5 and $10.</p>');
  assert.equal(md('$ a$ $b $ $c$5 $d$e x$f$'), '<p>$ a$ $b $ $c$5 $d$e x$f$</p>');
  assert.equal(md('\\$a$ and $b\\$c$'), '<p>$a$ and $b$c$</p>');
  assert.equal(md('`$a$`'), '<p><code>$a$</code></p>');
  // the TeX is kept as written: no emphasis, no entities, no emoji
  assert.equal(md('$a_1 *b* c_2 :tada: &amp;$'), `<p>${m('a_1 *b* c_2 :tada: &amp;')}</p>`);
  assert.equal(md('*$x$*'), `<p><em>${m('x')}</em></p>`);
});

test('display math: $$ blocks and math fences, set apart', () => {
  const d = (tex, at = '') => `<div class="math math-display"${at} title="${escapeHtml(tex)}">${texToMathML(tex, { display: true })}</div>`;
  assert.equal(md('$$\n\\sum_i x_i < 1\n$$'), d('\\sum_i x_i < 1'));
  // the limits of a sum under it, in display
  assert.match(md('$$\n\\sum_i x_i < 1\n$$'), /<math display="block"><semantics><mrow><munder><mo [^>]*largeop="true"[^>]*>∑<\/mo><mi>i<\/mi><\/munder>/);
  assert.equal(md('```math\na^2 + b^2\n```'), d('a^2 + b^2'));
  assert.equal(md('$$\na\nb$$\n\nnext'), `${d('a\nb')}\n<p>next</p>`);
  assert.equal(md('> $$\n> x\n> $$'), `<blockquote>\n${d('x')}\n</blockquote>`);
  // unclosed, or broken by a blank line: a paragraph, as on GitHub
  assert.equal(md('$$\nx\n\ny'), '<p>$$\nx</p>\n<p>y</p>');
  assert.match(renderMarkdown('$$\nx\n$$\n\ntext'), /^<div class="math math-display" data-line="0" title="x"><math display="block"><semantics><mrow><mi>x<\/mi><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/div>\n<p data-line="4">/);
});

test('maths: a \\newcommand in a formula holds for the formulas after it, as GitHub\'s MathJax has it', () => {
  const mathml = (html) => html.replace(/<annotation[^>]*>[^<]*<\/annotation>/g, '');
  const html = mathml(renderMarkdown([
    'Before: $\\R$.', '', '$$', '\\newcommand{\\R}{\\mathbb{R}}', '\\newcommand{\\norm}[2][2]{\\lVert #2 \\rVert_{#1}}', '\\DeclareMathOperator{\\Rk}{Rk}', '$$', '',
    'Then $x \\in \\R$, $\\norm{v}$, $\\norm[1]{v}$, $\\Rk A$ (as $\\sin A$).', '', '```math', '\\renewcommand{\\R}{\\mathbb{Q}}\\R', '```', '', '- in a list: $\\R$',
    '', '| $\\R$ |', '|---|', '| $\\def\\a{\\a\\a}\\a$ |',
  ].join('\n')));
  // used before it is defined: unknown, as MathJax has it
  assert.match(html, /Before: <span class="math math-inline" title="\$\\R\$"><math><semantics><mrow><mtext class="tex-unknown">\\R<\/mtext>/);
  // the definitions' formula shows nothing
  assert.match(html, /<div class="math math-display" data-line="2" title="[^"]*"><math display="block"><semantics><mrow><\/mrow><\/semantics><\/math><\/div>/);
  assert.match(html, /Then <span[^>]*><math><semantics><mrow><mi>x<\/mi><mo[^>]*>∈<\/mo><mi>ℝ<\/mi>/);
  assert.match(html, /‖<\/mo><mi>v<\/mi><msub><mo[^>]*>‖<\/mo><mn>2<\/mn><\/msub>/);
  assert.match(html, /‖<\/mo><mi>v<\/mi><msub><mo[^>]*>‖<\/mo><mn>1<\/mn><\/msub>/);
  assert.match(html, /<mi>Rk<\/mi><mspace width="0.1667em"\/><mi>A<\/mi>[\s\S]*<mi>sin<\/mi><mspace width="0.1667em"\/><mi>A<\/mi>/);
  // redefined, in reading order, for the list and the table after it
  assert.match(html, /in a list: <span[^>]*><math><semantics><mrow><mi>ℚ<\/mi>/);
  assert.match(html, /<th><span[^>]*><math><semantics><mrow><mi>ℚ<\/mi>/);
  // a macro that never stops: an error, at once
  assert.match(html, /<mtext class="tex-error" title="\\a: macros nested over 100 deep">/);
  // one page's macros are not the next one's
  assert.match(renderMarkdown('$\\R$'), /tex-unknown/);
  // escaped as typed text is
  const evil = renderMarkdown('$\\newcommand{\\x}{\\text{<script>"&"}}$ $\\x$');
  assert.doesNotMatch(evil, /<script|"&"/);
  assert.match(evil, /<mtext>&lt;script&gt;&quot;&amp;&quot;<\/mtext>/);
});

test('maths with macros: linear time', () => {
  assertLinear('Markdown maths, macros used and defined', (n) => {
    const s = `$\\newcommand{\\R}{\\mathbb{R}}$\n\n${'Some $x \\in \\R$ and $\\def\\f#1{#1^2}\\f{y}$, $$\\R^n$$\n'.repeat(n)}`;
    return () => renderMarkdown(s);
  }, { n: 2000 });
});

test('Mermaid diagrams show their source, drawn only on github.com', () => {
  const out = renderMarkdown('```mermaid\ngraph TD; A-->B\n```');
  assert.match(out, /^<div class="mermaid-source" data-line="0"><p class="mermaid-note">Mermaid diagram — drawn on github.com; its source:<\/p>/);
  assert.match(out, /<pre lang="mermaid"><code class="language-mermaid">graph TD; A--&gt;B\n<\/code><\/pre><\/div>$/);
  // documents cannot dress raw HTML up as these
  assert.equal(md('a <span class="math math-inline mermaid-note">x</span><button data-renderer="github">b</button>'),
    '<p>a <span>x</span>b</p>');
});

test('emoji shortcodes become emoji, outside code; unknown ones stay as written', () => {
  assert.equal(md(':tada: :+1: :warning: :-1: :t-rex:'), '<p>🎉 👍 ⚠️ 👎 🦖</p>');
  assert.equal(md('done:white_check_mark:!'), '<p>done✅!</p>');
  assert.equal(md(':nope: :constructor: :toString: :TADA: 10:30:00 ::'), '<p>:nope: :constructor: :toString: :TADA: 10:30:00 ::</p>');
  assert.equal(md('`:tada:`\n\n    :tada:'), '<p><code>:tada:</code></p>\n<pre><code>:tada:\n</code></pre>');
  assert.equal(md('[:rocket: go](x.md) https://x.org/:tada:'),
    '<p><a href="x.md">🚀 go</a> <a href="https://x.org/:tada" rel="nofollow noopener" target="_blank">https://x.org/:tada</a>:</p>');
  assert.match(md('# :sparkles: New'), /<\/a>✨ New<\/h1>$/);
});

test('every task box the renderer emits can be ticked by toggleTask', () => {
  const docs = [
    '- [ ] a\n- [x] b',
    '---\ntitle: x\n---\n- [ ] after front matter',
    '- a\n  - [ ] nested\n    1. [x] deeper',
    '- [ ] lazy\ncontinuation\n- [ ] next',
    '- item\n\n  ```\n  - [ ] not a task\n  ```\n- [ ] task',
    '> - [ ] in quote\n> > 1) [x] in nested quote',
    '- > - [ ] in quote in list',
    '1. > * [x] in quote in numbered item',
    '- [ ] crlf\r\n- [x] crlf',
  ];
  for (const doc of docs) {
    const lines = [...renderMarkdown(doc).matchAll(/class="task-list-item-checkbox"[^>]*data-line="(\d+)"/g)];
    assert.ok(lines.length > 0, doc);
    for (const [, line] of lines) assert.notEqual(toggleTask(doc, +line), doc, `${JSON.stringify(doc)} line ${line}`);
  }
});

test('list items indented 1–3 spaces more than the first, not enough to nest, are its siblings (#104)', () => {
  const html = renderMarkdown('- a\n - b\n  - c\n   - d\n  - e\n - f\n- g');
  assert.equal((html.match(/<ul/g) || []).length, 1, html);
  assert.equal((html.match(/<li/g) || []).length, 7, html);
  const ol = renderMarkdown('1. a\n\n  2. b\n\n   3. c');
  assert.equal((ol.match(/<ol/g) || []).length, 1, ol);
  assert.doesNotMatch(ol, /start=/);
  // deep enough, it nests
  assert.match(renderMarkdown('- a\n  - b'), /<li data-line="0">a\n<ul>\n<li>b<\/li>/);
});

test('a loose task list: the box in the first paragraph, as GitHub has it (#105)', () => {
  const html = renderMarkdown('- [ ] a\n- [x] b\n\n  c');
  assert.match(html, /<li class="task-list-item" data-line="0"><p><input type="checkbox" class="task-list-item-checkbox" data-line="0" disabled> a<\/p><\/li>/);
  assert.match(html, /<li class="task-list-item" data-line="1"><p><input [^>]*checked[^>]*> b<\/p>\n<p>c<\/p><\/li>/);
  // tight, and one whose first block is no paragraph, as before
  assert.match(renderMarkdown('- [ ] a'), /<li class="task-list-item" data-line="0"><input [^>]*> a<\/li>/);
  assert.match(renderMarkdown('- [ ]\n\n  # h\n- b'), /<li class="task-list-item" data-line="0"><input [^>]*> <h1/);
});

// ---------------------------------------------------------------- #125

test('a fence\'s info string is decoded before its first word is taken: no classes slipped in (#125)', () => {
  assert.equal(md('```x&#32;sr-only\nhi\n```'), '<pre lang="x"><code class="language-x">hi\n</code></pre>');
  assert.equal(md('```x&#9;y\nhi\n```'), '<pre lang="x"><code class="language-x">hi\n</code></pre>');
});

test('a reference definition\'s URL and title are decoded, as an inline link\'s are (#125)', () => {
  assert.equal(md('[a]\n\n[a]: https://x.com/?a=1&amp;b=2 "Tom &amp; Jerry"'),
    '<p><a href="https://x.com/?a=1&amp;b=2" title="Tom &amp; Jerry" rel="nofollow noopener" target="_blank">a</a></p>');
  assert.equal(md('[a]\n\n[a]: javascript&#58;alert(1)'), '<p>a</p>');
  // a backslash escape and an entity are read in one pass: \&lt; is "&lt;", as written
  assert.equal(md('[a](/?x=\\&lt;) [b]\n\n[b]: /?y=\\&amp;'), '<p><a href="/?x=&amp;lt;">a</a> <a href="/?y=&amp;amp;">b</a></p>');
});

test('links cannot contain links: the inner one wins (#125)', () => {
  assert.equal(md('[foo [bar](/uri)](/uri)'), '<p>[foo <a href="/uri">bar</a>](/uri)</p>');
  assert.equal(md('[foo *[bar [baz](/uri)](/uri)*](/uri)'), '<p>[foo <em>[bar <a href="/uri">baz</a>](/uri)</em>](/uri)</p>');
  assert.equal(md('[foo [bar]](/uri)\n\n[bar]: /b'), '<p>[foo <a href="/b">bar</a>](/uri)</p>');
  // an image, a code span, or brackets that are no link are fine
  assert.equal(md('[![moon](moon.jpg)](/uri)'), '<p><a href="/uri"><img src="moon.jpg" alt="moon"></a></p>');
  assert.equal(md('[foo `[bar](/u)`](/uri)'), '<p><a href="/uri">foo <code>[bar](/u)</code></a></p>');
  assert.equal(md('[x [y]][z]\n\n[z]: /z'), '<p><a href="/z">x [y]</a></p>');
});

test('links in links: linear time (#125)', () => {
  assertLinear('nested links', (n) => {
    const s = '['.repeat(n) + 'a' + '](u)'.repeat(n);
    return () => renderMarkdown(s);
  }, { n: 2000 });
  assertLinear('a link around many brackets', (n) => {
    const s = `[${'[x] '.repeat(n)}](u)`;
    return () => renderMarkdown(s);
  }, { n: 5000 });
});

test('processing instructions, <!DOCTYPE> and CDATA are not shown, as in a browser (#125)', () => {
  assert.equal(md('<!DOCTYPE html>\nx'), '<p>x</p>');
  assert.equal(md('<?xml version="1.0"?>\n\nx'), '<p>x</p>');
  assert.equal(md('<![CDATA[\nfoo\n]]>\n\nx'), '<p>x</p>');
  assert.equal(sanitizeHtml('a <?php echo 1; ?> b <!x> c'), 'a  b  c');
});

test('a list item may begin with at most one blank line (#125)', () => {
  assert.equal(md('-\n\n  foo'), '<ul>\n<li></li>\n</ul>\n<p>foo</p>');
  assert.equal(md('-\n  foo\n\n  bar'), '<ul>\n<li><p>foo</p>\n<p>bar</p></li>\n</ul>');
  assert.equal(md('- a\n-\n\n- c'), '<ul>\n<li><p>a</p></li>\n<li></li>\n<li><p>c</p></li>\n</ul>');
});

test('GitHub\'s renderer\'s maths is typeset here, its diagrams shown as their source (#125)', () => {
  // as the API sends them
  const run = 'data-run-id="050d094c03657392be873273b4645337"';
  const html = `<p dir="auto">Euler <math-renderer class="js-inline-math" style="display: inline-block" ${run}>$e^{i\\pi}=-1$</math-renderer></p>
<p dir="auto"><math-renderer class="js-display-math" style="display: block" ${run}>$$
\\frac{1}{2} &lt; x
$$</math-renderer></p>
<section class="js-render-needs-enrichment render-needs-enrichment position-relative" data-identity="5e4a" data-host="https://viewscreen.githubusercontent.com" data-type="mermaid" aria-label="mermaid rendered output container">
  <div class="js-render-enrichment-target" data-plain="graph TD; A--&gt;B
" dir="auto">
    <div class="render-plaintext-hidden" dir="auto">
      <pre lang="mermaid" aria-label="Raw mermaid code" class="notranslate">graph TD; A--&gt;B
</pre>
    </div>
  </div>
  <span class="js-render-enrichment-loader" role="presentation"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M15 8a7.002 7.002 0 00-7-7"></path></svg><span class="sr-only">Loading</span></span>
</section>`;
  const out = sanitizeGithubHtml(html);
  assert.ok(out.startsWith(`<p dir="auto">Euler <span class="math math-inline" title="$e^{i\\pi}=-1$">${texToMathML('e^{i\\pi}=-1')}</span></p>\n`), out);
  assert.ok(out.includes(`\n<div class="math math-display" title="\n\\frac{1}{2} &lt; x\n">${texToMathML('\n\\frac{1}{2} < x\n', { display: true })}</div>\n`), out);
  assert.ok(out.endsWith('<div class="mermaid-source"><p class="mermaid-note">Mermaid diagram — drawn on github.com; its source:</p><pre lang="mermaid"><code class="language-mermaid">graph TD; A--&gt;B\n</code></pre></div>'), out);
  assert.doesNotMatch(out, /math-renderer|<svg|Loading|\$\$/);
  // the rest as sanitizeHtml has it
  assert.equal(sanitizeGithubHtml('<p onclick="x">a</p><script>b</script>'), sanitizeHtml('<p onclick="x">a</p><script>b</script>'));
});
