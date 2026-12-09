import { test } from 'node:test';
import assert from 'node:assert/strict';
import { htmlToMarkdown, markdownToPaste, parseHtml, convertHtml } from '../src/htmlmd.js';
import { pasteLink, inCode, insertMarkdown } from '../src/edit.js';
import { renderMarkdown } from '../src/markdown.js';

const md = htmlToMarkdown;

// ---------------------------------------------------------------- the tree

test('parseHtml: implied end tags, stray end tags, raw text, comments, attributes', () => {
  const t = parseHtml('<p>a<p>b<ul><li>x<li>y</ul></div><!-- c --><script>if (a<b) {}</script><a href=x title=\'q "w"\'>l</a>');
  const tags = (n) => (typeof n === 'string' ? n : `${n.tag}(${n.children.map(tags).join(',')})`);
  assert.equal(t.children.map(tags).join(','), 'p(a),p(b),ul(li(x),li(y)),a(l)');
  assert.deepEqual(t.children[3].attrs, { href: 'x', title: 'q "w"' });
  // entities in text and attributes; a lone "<" is text
  const u = parseHtml('<p title="a&amp;b">1 &lt; 2 &copy; < 3</p>');
  assert.equal(u.children[0].attrs.title, 'a&b');
  assert.equal(u.children[0].children[0], '1 < 2 © < 3');
  // table cells and rows close one another
  const tb = parseHtml('<table><tr><td>1<td>2<tr><td>3</table>');
  assert.equal(tb.children.map(tags).join(), 'table(tr(td(1),td(2)),tr(td(3)))');
});

test('parseHtml: the Windows clipboard fragment markers, unclosed and malformed input', () => {
  const t = parseHtml('<html><body>junk<!--StartFragment--><b>x</b><!--EndFragment-->more</body></html>');
  assert.equal(t.children.length, 1);
  assert.equal(t.children[0].tag, 'b');
  for (const bad of ['<', '<a', '<a href="', '<p>', '</p>', '<!--', '<![if', '<b><i>x</b></i>', '<' + 'a<'.repeat(5000)]) {
    assert.doesNotThrow(() => htmlToMarkdown(bad), bad.slice(0, 20));
  }
  // deep nesting is capped, not a stack overflow
  assert.doesNotThrow(() => htmlToMarkdown('<div>'.repeat(5000) + 'x'));
  assert.doesNotThrow(() => htmlToMarkdown('<ul><li>'.repeat(3000) + 'x'));
});

// ---------------------------------------------------------------- inline

test('emphasis, strikethrough, code spans; whitespace kept outside the markers', () => {
  assert.equal(md('<p>a <b>bold</b>, <strong>strong</strong>, <i>it</i>, <em>em</em>, <del>gone</del></p>'),
    'a **bold**, **strong**, *it*, *em*, ~~gone~~');
  assert.equal(md('<p>a<b> b </b>c</p>'), 'a **b** c');
  assert.equal(md('<p><b><i>both</i></b> <b>x<b>y</b></b></p>'), '***both*** **xy**');
  assert.equal(md('<p><code>a`b</code> and <code>`x</code> and <tt>t</tt></p>'), '``a`b`` and `` `x `` and `t`');
  assert.equal(md('<p><b></b><i> </i>x</p>'), 'x');
  assert.equal(md('<p>H<sub>2</sub>O, x<sup>2</sup>, <kbd>Ctrl</kbd></p>'), 'H<sub>2</sub>O, x<sup>2</sup>, <kbd>Ctrl</kbd>');
});

test('text is escaped so that it stays text', () => {
  assert.equal(md('<p>2 * 3 = 6, a_b, _x_, [y], `z`, ~w~, \\ , &lt;div&gt;, &amp;amp;</p>'),
    '2 \\* 3 = 6, a_b, \\_x\\_, \\[y\\], \\`z\\`, \\~w\\~, \\\\ , \\<div>, \\&amp;');
  // what would start a block, at the start of a line
  assert.equal(md('<p># not a heading</p><p>- not a list</p><p>+ nor</p><p>1. not ordered</p><p>&gt; not quoted</p><p>===</p>'),
    '\\# not a heading\n\n\\- not a list\n\n\\+ nor\n\n1\\. not ordered\n\n\\> not quoted\n\n\\===');
  assert.equal(md('<p>line<br>- two<br>3) three</p>'), 'line\\\n\\- two\\\n3\\) three');
  // and renders as the text it was
  const out = renderMarkdown(md('<p># a *b* [c](d) `e` &lt;b&gt;x&lt;/b&gt; 1. ~~f~~</p>'));
  assert.match(out, /<p[^>]*># a \*b\* \[c\]\(d\) `e` &lt;b&gt;x&lt;\/b&gt; 1\. ~~f~~<\/p>/);
});

test('links and images', () => {
  assert.equal(md('<p>see <a href="https://example.com/a b(c)" title="T &quot;q&quot;">the <b>site</b></a></p>'),
    'see [the **site**](https://example.com/a%20b%28c%29 "T \\"q\\"")');
  assert.equal(md('<a href="https://example.com/">https://example.com</a>'), 'https://example.com');
  assert.equal(md('<a href="javascript:alert(1)">x</a> <a href="#top">top</a> <a>none</a>'), 'x top none');
  assert.equal(md('<a href="https://a.b/"><img src="https://a.b/i.png" alt="logo [x]"></a>'), '[![logo \\[x\\]](https://a.b/i.png)](https://a.b/)');
  assert.equal(md('<p>a<img src="data:image/png;base64,AAAA" alt="x">b<img src="file:///C:/x.png">c</p>'), 'abc');
  assert.equal(md('<a href="https://x.y/"></a>'), '');
});

test('line breaks; non-breaking spaces; whitespace collapsed', () => {
  assert.equal(md('<p>a<br>b<br/><br>c</p>'), 'a\\\nb\n\nc');
  assert.equal(md('<p>  a \n\t b&nbsp;&nbsp;c  </p>'), 'a b c');
  assert.equal(md('<p>a<br></p>'), 'a');
});

// ---------------------------------------------------------------- blocks

test('headings, paragraphs, rules, block quotes', () => {
  assert.equal(md('<h1>One</h1><h3>Three <b>bold</b><br>more</h3><p>p1</p><hr><p>p2</p>'), '# One\n\n### Three bold more\n\np1\n\n---\n\np2');
  assert.equal(md('<blockquote><p>a</p><blockquote><p>b</p></blockquote></blockquote>'), '> a\n>\n> > b');
  assert.equal(md('<div>a<div>b</div>c</div>'), 'a\n\nb\n\nc');
  assert.equal(md('<h2></h2>'), '');
});

test('code blocks keep their text and language', () => {
  assert.equal(md('<pre><code class="language-js">if (a &lt; b) {\n  x();\n}\n</code></pre>'), '```js\nif (a < b) {\n  x();\n}\n```');
  assert.equal(md('<pre lang="python">print(1)</pre>'), '```python\nprint(1)\n```');
  assert.equal(md('<div class="highlight highlight-source-shell"><pre><span class="pl-c1">ls</span> -l</pre></div>'), '```shell\nls -l\n```');
  assert.equal(md('<pre>a\n```\nb</pre>'), '````\na\n```\nb\n````');
  assert.equal(md('<pre>one<br>two</pre>'), '```\none\ntwo\n```');
});

test('lists: bullets, numbers, nesting, tasks, loose items', () => {
  assert.equal(md('<ul><li>a</li><li>b<ul><li>c</li></ul></li></ul>'), '- a\n- b\n  - c');
  assert.equal(md('<ol start="9"><li>a</li><li>b<ol><li>c</li></ol></li></ol>'), '9. a\n10. b\n    1. c');
  assert.equal(md('<ul><li><input type="checkbox" disabled> todo</li><li><input type="checkbox" checked disabled> done</li></ul>'), '- [ ] todo\n- [x] done');
  assert.equal(md('<ul><li><p>one</p><p>two</p></li><li><p>three</p></li></ul>'), '- one\n\n  two\n- three');
  assert.equal(md('<ul><li><pre>code</pre></li></ul>'), '- ```\n  code\n  ```');
  assert.equal(md('<ul><li></li></ul>'), '-');
  // the Markdown renders as the same list
  const out = renderMarkdown(md('<ol><li>a<ul><li>b</li><li><input type="checkbox" checked> c</li></ul></li><li>d</li></ol>'));
  assert.match(out, /<ol[^>]*>\s*<li[^>]*>a\s*<ul class="contains-task-list">\s*<li>b<\/li>\s*<li class="task-list-item"><input[^>]*checked[^>]*> c<\/li>\s*<\/ul>\s*<\/li>\s*<li[^>]*>d<\/li>\s*<\/ol>/);
});

test('tables: header, alignment, escaped pipes, breaks in cells, colspan', () => {
  const html = '<table><thead><tr><th>Name</th><th align="center">A|B</th><th style="text-align:right">N</th></tr></thead>'
    + '<tbody><tr><td><b>x</b></td><td>1<br>2</td><td><code>a|b</code></td></tr><tr><td colspan="2">wide</td><td>3</td></tr></tbody></table>';
  const out = md(html);
  const r = renderMarkdown(out);
  assert.match(r, /<th>Name<\/th><th align="center">A\|B<\/th><th align="right">N<\/th>/);
  assert.match(r, /<td><strong>x<\/strong><\/td><td align="center">1<br>2<\/td><td align="right"><code>a\|b<\/code><\/td>/);
  assert.match(r, /<td>wide<\/td><td align="center"><\/td><td align="right">3<\/td>/);
  // a table without <thead>: its first row is the header
  assert.match(renderMarkdown(md('<table><tr><td>h</td></tr><tr><td>v</td></tr></table>')), /<thead>\s*<tr><th>h<\/th><\/tr>\s*<\/thead>\s*<tbody>\s*<tr><td>v<\/td><\/tr>/);
});

test('dropped: scripts, styles, comments, forms, hidden anchors', () => {
  assert.equal(md('<style>p{color:red}</style><script>alert("<p>x</p>")</script><!-- note --><p>a</p><noscript>n</noscript><button>b</button><svg><text>s</text></svg>'), 'a');
  assert.equal(md('<h2><a class="anchor" aria-hidden="true" href="#x"><svg class="octicon"><path d="M0"/></svg></a>Heading</h2>'), '## Heading');
});

// ---------------------------------------------------------------- maths

test('maths: MathML with a TeX annotation is $…$, or $$…$$ on lines of its own; the TeX unescaped', () => {
  const ann = (tex, display = false) => `<math${display ? ' display="block"' : ''}><semantics><mrow><mi>x</mi></mrow>`
    + `<annotation encoding="application/x-tex">${tex}</annotation></semantics></math>`;
  // Markdown's characters in the TeX stay as they are; entities are decoded
  assert.equal(md(`<p>Let ${ann('\\frac{a_1}{b} &lt; c*d*e [x](y) &lt;b&gt;')} be.</p>`), 'Let $\\frac{a_1}{b} < c*d*e [x](y) <b>$ be.');
  assert.equal(md(`<p>a</p><div class="math math-display">${ann('\\sum_i x_i', true)}</div><p>b</p>`), 'a\n\n$$\n\\sum_i x_i\n$$\n\nb');
  // a <math display="block"> on its own (what copying just the formula gives), in a paragraph's run, in a list
  assert.equal(md(ann('x^2', true)), '$$\nx^2\n$$');
  assert.equal(md(`<p>see ${ann('x', true)} here</p>`), 'see\n\n$$\nx\n$$\n\nhere');
  assert.equal(md(`<ul><li>item ${ann('a \\\\\n\nb', true)}</li></ul>`), '- item\n\n  $$\n  a \\\\\n  b\n  $$');
  // TeX that $…$ cannot hold: $`…`$, a math fence
  assert.equal(md(`<p>${ann('\\text{$a$}')}</p>`), '$`\\text{$a$}`$');
  assert.equal(md(`<p>${ann('x\\')}</p>`), '$`x\\`$');
  assert.equal(md(ann('a$$b', true)), '```math\na$$b\n```');
  // inline TeX on one line, its comments gone first
  assert.equal(md(`<p>${ann('a + % note\n b')}</p>`), '$a + b$');
  // in a table cell: pipes escaped, which the table takes out again
  const table = md(`<table><tr><th>h</th></tr><tr><td>${ann('\\|x\\| | y')}</td></tr></table>`);
  assert.equal(table, '| h              |\n| -------------- |\n| $\\\\|x\\\\| \\| y$ |');
  assert.match(renderMarkdown(table), /<annotation encoding="application\/x-tex">\\\|x\\\| \| y<\/annotation>/);
  // a deck (jimbeamer) has $…$ only
  assert.equal(convertHtml(`<p>${ann('\\text{$a$}')}</p>`, { deck: true }).markdown, '$\\text{$a$}$');
  // formatted, so pasted as Markdown
  assert.equal(markdownToPaste(`<span>${ann('x^2')}</span>`, 'x\n2'), '$x^2$');
});

test('maths: what the preview shows comes back as the Markdown it was rendered from', () => {
  for (const src of ['Euler: $e^{i\\pi} + 1 = 0$, and $a < b$.', 'Sum\n\n$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$',
    '$$\n\\begin{aligned}\na &= b \\\\\nc &= d\n\\end{aligned}\n$$', 'Odd: $`\\text{$x$}`$ and $\\{x \\mid x > 0\\}$.']) {
    assert.equal(md(renderMarkdown(src)), src);
  }
  // a math fence comes back as $$ lines
  assert.equal(md(renderMarkdown('```math\nx^2\n```')), '$$\nx^2\n$$');
});

test('maths from elsewhere: KaTeX, MathJax, Wikipedia; MathML without TeX as its text', () => {
  // KaTeX: the <math> (with the TeX) and an aria-hidden visual copy: the formula once
  const katex = '<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><msup><mi>x</mi><mn>2</mn></msup></mrow>'
    + '<annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="base"><span class="mord mathnormal">x</span>'
    + '<span class="msupsub"><span class="mord mtight">2</span></span></span></span></span>';
  assert.equal(md(`<p>is ${katex}.</p>`), 'is $x^2$.');
  assert.equal(md(`<p>is ${katex.replace(' aria-hidden="true"', '')}.</p>`), 'is $x^2$.');
  assert.equal(md(`<p>a</p><span class="katex-display">${katex.replace('<math ', '<math display="block" ')}</span>`), 'a\n\n$$\nx^2\n$$');
  // Wikipedia: a hidden <math>, its TeX in {\displaystyle …}, and an aria-hidden image
  assert.equal(md('<p>so <span class="mwe-math-element"><span class="mwe-math-mathml-inline" style="display: none;"><math><semantics><mrow><mi>x</mi></mrow>'
    + '<annotation encoding="application/x-tex">{\\displaystyle x^{2}+y}</annotation></semantics></math></span>'
    + '<img src="https://wikimedia.org/x.svg" class="mwe-math-fallback-image-inline" aria-hidden="true" alt="{\\displaystyle x^{2}}"></span> is</p>'), 'so $x^{2}+y$ is');
  assert.equal(md('<p><math><semantics><mi>x</mi><annotation encoding="application/x-tex">{\\displaystyle a}{b}</annotation></semantics></math></p>'), '${\\displaystyle a}{b}$');
  // MathJax 3's assistive MathML, without TeX: its text; its visual copy is aria-hidden
  assert.equal(md('<p>x <mjx-container class="MathJax"><mjx-math aria-hidden="true"><mjx-mi>q</mjx-mi></mjx-math>'
    + '<mjx-assistive-mml><math><mi>x</mi><mo>+</mo><mn>1</mn></math></mjx-assistive-mml></mjx-container> y</p>'), 'x $x+1$ y');
  // other annotations are not TeX; an aria-hidden <math> is not there
  assert.equal(md('<p><math><semantics><mi>y</mi><annotation encoding="text/plain">why</annotation><annotation-xml encoding="MathML-Content"><ci>z</ci></annotation-xml></semantics></math></p>'), '$y$');
  assert.equal(md('<p>a <math aria-hidden="true"><mi>x</mi></math>b</p>'), 'a b');
  assert.equal(md('<p>a <math></math>b</p>'), 'a b');
});

// ---------------------------------------------------------------- what clipboards hold

test('a copy from a GitHub README', () => {
  const html = '<meta charset="utf-8"><div class="markdown-heading" dir="auto"><h2 tabindex="-1" class="heading-element" dir="auto">Install</h2><a id="user-content-install" class="anchor" aria-label="Permalink: Install" href="#install"><svg class="octicon octicon-link" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="m7.775"></path></svg></a></div>'
    + '<p dir="auto">Run <code>npm i</code> then see the <a href="https://github.com/o/r/blob/main/docs/x.md">docs</a>:</p>'
    + '<div class="highlight highlight-source-shell notranslate position-relative overflow-auto" dir="auto"><pre>npm install meditor</pre><div class="zeroclipboard-container"><clipboard-copy aria-label="Copy" class="ClipboardButton btn" data-copy-feedback="Copied!" tabindex="0" role="button"><svg aria-hidden="true" height="16"><path d="M0"></path></svg></clipboard-copy></div></div>'
    + '<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" id="" disabled="" class="task-list-item-checkbox" checked=""> done</li></ul>'
    + '<div class="markdown-alert markdown-alert-note" dir="auto"><p class="markdown-alert-title" dir="auto"><svg class="octicon octicon-info mr-2" viewBox="0 0 16 16" aria-hidden="true"><path d="M0"></path></svg>Note</p><p dir="auto">Careful.</p></div>';
  assert.equal(md(html), '## Install\n\nRun `npm i` then see the [docs](https://github.com/o/r/blob/main/docs/x.md):\n\n```shell\nnpm install meditor\n```\n\n- [x] done\n\nNote\n\nCareful.');
});

test('a copy from Google Docs: the font-weight:normal wrapper, styled spans, nested lists, a table', () => {
  const html = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b3c4d-7fff-1234-5678-9abcdef01234">'
    + '<h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;"><span style="font-size:20pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;">Plan</span></h1>'
    + '<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;"><span style="font-size:11pt;font-family:Arial,sans-serif;font-weight:400;font-style:normal;white-space:pre-wrap;">Plain, </span><span style="font-size:11pt;font-family:Arial,sans-serif;font-weight:700;font-style:normal;white-space:pre-wrap;">bold</span><span style="font-size:11pt;font-weight:400;font-style:italic;white-space:pre-wrap;"> italic</span><span style="font-size:11pt;font-weight:400;text-decoration:line-through;white-space:pre-wrap;">struck</span><span style="font-size:11pt;font-family:\'Courier New\',monospace;font-weight:400;white-space:pre-wrap;">code()</span></p>'
    + '<br><ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:disc;font-size:11pt;" aria-level="1"><p dir="ltr" style="line-height:1.38;" role="presentation"><span style="font-size:11pt;font-weight:400;">One</span></p></li>'
    + '<ul style="margin-top:0;margin-bottom:0;padding-inline-start:48px;"><li dir="ltr" style="list-style-type:circle;" aria-level="2"><p dir="ltr" role="presentation"><span style="font-weight:400;">One.one</span></p></li></ul>'
    + '<li dir="ltr" style="list-style-type:disc;" aria-level="1"><p dir="ltr" role="presentation"><a href="https://example.com/" style="text-decoration:none;"><span style="color:#1155cc;font-weight:400;text-decoration:underline;">Two</span></a></p></li></ul>'
    + '<div dir="ltr" style="margin-left:0pt;" align="left"><table style="border:none;border-collapse:collapse;"><colgroup><col width="100"><col width="100"></colgroup><tbody><tr style="height:0pt"><td style="border-left:solid #000000 1pt;"><p dir="ltr" style="line-height:1.2;"><span style="font-weight:700;">K</span></p></td><td><p dir="ltr"><span style="font-weight:700;">V</span></p></td></tr><tr><td><p dir="ltr"><span style="font-weight:400;">a</span></p></td><td><p dir="ltr"><span style="font-weight:400;">b</span></p></td></tr></tbody></table></div>'
    + '</b><br class="Apple-interchange-newline">';
  assert.equal(md(html), '# Plan\n\nPlain, **bold** *italic*~~struck~~`code()`\n\n- One\n  - One.one\n- [Two](https://example.com/)\n\n| **K** | **V** |\n| ----- | ----- |\n| a     | b     |');
});

test('a copy from Word: Mso classes, list paragraphs, conditional comments', () => {
  const html = '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=Generator content="Microsoft Word 15"><style><!-- p.MsoNormal {margin:0cm;} --></style><!--[if gte mso 9]><xml><o:OfficeDocumentSettings></o:OfficeDocumentSettings></xml><![endif]--></head><body lang=EN-US style=\'tab-interval:36.0pt\'><!--StartFragment-->'
    + '<p class=MsoNormal><b><span lang=EN-GB style=\'mso-bidi-font-weight:normal\'>Title<o:p></o:p></span></b></p>'
    + '<p class=MsoNormal>Some <i style=\'mso-bidi-font-style:normal\'>italic</i> text.<o:p></o:p></p>'
    + '<p class=MsoListParagraphCxSpFirst style=\'text-indent:-18.0pt;mso-list:l0 level1 lfo1\'><![if !supportLists]><span style=\'font-family:Symbol;mso-fareast-font-family:Symbol\'><span style=\'mso-list:Ignore\'>·<span style=\'font:7.0pt "Times New Roman"\'>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>Bullet<o:p></o:p></p>'
    + '<p class=MsoListParagraphCxSpLast style=\'margin-left:72.0pt;mso-add-space:auto;text-indent:-18.0pt;mso-list:l0 level2 lfo1\'><![if !supportLists]><span style=\'font-family:"Courier New"\'><span style=\'mso-list:Ignore\'>o<span style=\'font:7.0pt "Times New Roman"\'>&nbsp;&nbsp; </span></span></span><![endif]>Sub<o:p></o:p></p>'
    + '<p class=MsoListParagraphCxSpFirst style=\'mso-list:l1 level1 lfo2\'><![if !supportLists]><span style=\'mso-list:Ignore\'>1.<span>&nbsp; </span></span><![endif]>First<o:p></o:p></p>'
    + '<p class=MsoListParagraphCxSpLast style=\'mso-list:l1 level1 lfo2\'><![if !supportLists]><span style=\'mso-list:Ignore\'>2.<span>&nbsp; </span></span><![endif]>Second<o:p></o:p></p>'
    + '<!--EndFragment--></body></html>';
  assert.equal(md(html), '**Title**\n\nSome *italic* text.\n\n- Bullet\n  - Sub\n\n1. First\n2. Second');
});

test('markdownToPaste: plain text when the HTML adds nothing', () => {
  assert.equal(markdownToPaste('<span style="color:red">just text</span>', 'just text'), null);
  assert.equal(markdownToPaste('<p>one</p><p>two</p>', 'one\ntwo'), null);
  assert.equal(markdownToPaste('<a href="https://x.y/">https://x.y</a>', 'https://x.y'), null);
  assert.equal(markdownToPaste('', 'x'), null);
  assert.equal(markdownToPaste('plain, no tags', 'plain, no tags'), null);
  // text with characters Markdown would read, but no formatting: as it was
  assert.equal(markdownToPaste('<p>a * b</p>', 'a * b'), null);
  // a code editor's copy (VS Code): plain, not a fenced block
  const vs = '<meta charset="utf-8"><div style="color: #cccccc;background-color: #1f1f1f;font-family: Consolas, \'Courier New\', monospace;font-weight: normal;font-size: 14px;line-height: 19px;white-space: pre;"><div><span style="color: #569cd6;">const</span><span style="color: #cccccc;"> x = </span><span style="color: #b5cea8;">1</span><span style="color: #cccccc;">;</span></div><br><div><span>x++;</span></div></div>';
  assert.equal(markdownToPaste(vs, 'const x = 1;\n\nx++;'), null);
  assert.equal(convertHtml(vs).markdown, '```\nconst x = 1;\n\nx++;\n```');
  // formatting: the Markdown
  assert.equal(markdownToPaste('<p>a <b>b</b></p>', 'a b'), 'a **b**');
  assert.equal(markdownToPaste('<h2>T</h2>', 'T'), '## T');
});

// ---------------------------------------------------------------- the editor's side

test('pasteLink: a URL over selected text makes a link', () => {
  const sel = (text, a, b) => ({ text, start: text.indexOf(a), end: text.indexOf(a) + (b ?? a).length });
  assert.deepEqual(pasteLink(sel('see the docs now', 'the docs'), 'https://x.y/d'), { text: 'see [the docs](https://x.y/d) now', start: 29, end: 29 });
  // spaces at the edges stay outside; the URL is trimmed
  assert.equal(pasteLink(sel('a word b', ' word '), '  https://x.y \n').text, 'a [word](https://x.y) b');
  // parentheses that do not pair up: in <…>
  assert.equal(pasteLink(sel('a b', 'b'), 'https://x.y/a)b').text, 'a [b](<https://x.y/a)b>)');
  assert.equal(pasteLink(sel('a b', 'b'), 'https://en.wikipedia.org/wiki/C_(language)').text, 'a [b](https://en.wikipedia.org/wiki/C_(language))');
  // not: no selection, not one URL, several lines, a URL selected, inside code
  assert.equal(pasteLink({ text: 'ab', start: 1, end: 1 }, 'https://x.y'), null);
  assert.equal(pasteLink(sel('a b', 'b'), 'see https://x.y'), null);
  assert.equal(pasteLink(sel('a b', 'b'), 'ftp://x.y'), null);
  assert.equal(pasteLink(sel('a\nb', 'a\nb'), 'https://x.y'), null);
  assert.equal(pasteLink(sel('go https://old.y now', 'https://old.y'), 'https://x.y'), null);
  assert.equal(pasteLink(sel('a `code` b', 'code'), 'https://x.y'), null);
  assert.equal(pasteLink(sel('```\nsome code\n```\n', 'code'), 'https://x.y'), null);
  assert.equal(pasteLink(sel('a ` ` b', 'b'), 'https://x.y').text, 'a ` ` [b](https://x.y)');
});

test('inCode: fences, code spans, escaped backticks', () => {
  const t = 'a `b` c ``d ` e`` f \\`g\n```js\nh\n```\ni\n~~~~\nj\n~~~\nk';
  const at = (s) => inCode(t, t.indexOf(s));
  assert.deepEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k'].map(at), [false, true, false, true, true, false, false, true, false, true, true]);
  // a line with backticks after ``` opens no fence
  assert.equal(inCode('```a`\nx', 6), false);
});

test('insertMarkdown: blocks get lines of their own', () => {
  assert.deepEqual(insertMarkdown({ text: 'ab', start: 1, end: 1 }, '**x**'), { text: 'a**x**b', start: 6, end: 6 });
  assert.equal(insertMarkdown({ text: 'ab', start: 1, end: 1 }, '# h\n\np').text, 'a\n\n# h\n\np\n\nb');
  assert.equal(insertMarkdown({ text: 'a\n\nb', start: 2, end: 2 }, '- x\n- y').text, 'a\n\n- x\n- y\n\nb');
  assert.equal(insertMarkdown({ text: 'a\n\n\nb', start: 3, end: 3 }, '## h').text, 'a\n\n## h\n\nb');
  assert.equal(insertMarkdown({ text: '  ', start: 2, end: 2 }, '- x\n- y').text, '  - x\n- y');
});

test('a pasted link\'s or image\'s address, title and alt text stay as they are, entities and backslashes too (#125)', () => {
  const trip = (html) => renderMarkdown(md(html)).replace(/ data-line="\d+"| rel="[^"]*"| target="[^"]*"/g, '');
  assert.equal(md('<a href="https://x.org/?a=&amp;lt;b">l</a>'), '[l](https://x.org/?a=\\&lt;b)');
  assert.equal(trip('<a href="https://x.org/?a=&amp;lt;b">l</a>'), '<p><a href="https://x.org/?a=&amp;lt;b">l</a></p>');
  assert.equal(trip('<a href="https://x.org/a\\_b?x=1&amp;y=2" title="t &amp;amp; u">l</a>'),
    '<p><a href="https://x.org/a\\_b?x=1&amp;y=2" title="t &amp;amp; u">l</a></p>');
  assert.equal(trip('<img src="a.png" alt="x &amp;lt; y \\_">'), '<p><img src="a.png" alt="x &amp;lt; y \\_"></p>');
  // a query's & is left alone, and an address shown as itself is still written bare
  assert.equal(md('<a href="https://x.org/?a=1&amp;b=2">https://x.org/?a=1&amp;b=2</a>'), 'https://x.org/?a=1&b=2');
  assert.equal(trip('<a href="https://x.org/?a=&amp;lt;">https://x.org/?a=&amp;lt;</a>'),
    '<p><a href="https://x.org/?a=&amp;lt;">https://x.org/?a=&amp;lt;</a></p>');
});
