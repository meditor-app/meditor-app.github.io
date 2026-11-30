import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDeck, parseMeta, deckLabels, asBool } from '../src/jimbeamer.js';
import { isDeck, looksLikeDeck, isMarkdown, fileLanguage } from '../src/filetypes.js';
import { brokenLinks } from '../src/linkassist.js';
import { VECTORS } from './xss-vectors.js';

// Small decks, one construct (or a few) each; the shapes are those of jimbeamer's README and
// of the example deck in its tests (tests/conftest.py, EXAMPLE).

/** The slides of a rendered deck: [{cls, line, title, body}] */
function slides(html) {
  return [...html.matchAll(/<section class="([^"]*)" data-line="(\d+)"[^>]*>([\s\S]*?)<\/section>/g)].map(([, cls, line, inner]) => ({
    cls,
    line: +line,
    title: (inner.match(/<div class="jb-frametitle">([\s\S]*?)<\/div>/) || [])[1] ?? null,
    body: inner,
  }));
}
const text = (html) => html.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

test('a deck: by .jimd, by a modeline, or by what only a deck has, outside fenced code', () => {
  assert.ok(isMarkdown('talk.jimd') && fileLanguage('talk.jimd') === 'markdown');
  assert.ok(isDeck('talk.jimd', '# just a heading'));
  assert.ok(isDeck('a.md', '# T\n\n@theorem[x]\nbody\n@end'));
  assert.ok(isDeck('a.md', '# T\n@end'));
  assert.ok(isDeck('a.md', '  @columns'));
  assert.ok(isDeck('a.md', '@block{Title}'));
  assert.ok(isDeck('a.md', '@only<2->'));
  assert.ok(isDeck('a.md', 'x\n\n===\ntitle: y\n---'));
  assert.ok(isDeck('a.md', '* a\n  \\pausex\n* b'));
  assert.ok(isDeck('a.md', 'a \\xpause b'));
  assert.ok(isDeck('a.md', '# x\n\n<!-- vim: set filetype=jimbeamer: -->\n'));
  assert.ok(isDeck('a.md', `${'text\n'.repeat(200)}<!-- vim: set ft=jimbeamer: -->`));
  assert.ok(isDeck(null, '@note\nx\n@end'), 'the scratchpad');
  // not: a mail address, a decorator mid-sentence, a directive-like word with punctuation,
  // a fence about the format, a setext underline that is not ===, other file kinds
  assert.ok(!isDeck('a.md', 'write to me @ home, or @bob.'));
  assert.ok(!isDeck('a.md', 'use @Override on it'));
  assert.ok(!isDeck('a.md', '@foo.bar is a handle'));
  assert.ok(!isDeck('a.md', '```markdown\n@theorem\n===\n\\pausex\n```\ntext'));
  assert.ok(!isDeck('a.md', '~~~\n@end\n~~~'));
  assert.ok(!isDeck('a.md', 'Title\n=====\n'));
  assert.ok(!isDeck('a.md', '\\pauses are fine'));
  assert.ok(!isDeck('a.js', '@decorator\nclass X {}'));
  assert.ok(!isDeck('a.md', `${'text\n'.repeat(85)}@theorem\n`), 'only the first 80 lines are read');
  // a fence closes only on the same run, as in vim
  assert.ok(isDeck('a.md', '```\nx\n```\n@end'));
  assert.ok(!isDeck('a.md', '````\nx\n```\n@end\n````'));
  assert.equal(looksLikeDeck(''), false);
});

test('metadata: strings, lists, block scalars; comments taken out; flags read as jimbeamer does', () => {
  const m = parseMeta([
    "title: 'How to Give a Talk'",
    'subtitle: "And \\"Other\\" Problems"',
    'author: [Jane Doe, "John Roe"]',
    'institute:',
    '  - One',
    '  - Two',
    '<!--lang: en-->',
    '% date: never',
    '# a YAML comment',
    'aspectratio: 169   # wide',
    'short-institute:',
    "empty: ''",
    'header-includes: |',
    '  \\usepackage{x}',
    '',
    '  \\usepackage{y}',
    'toc: yes',
  ]);
  assert.equal(m.title, 'How to Give a Talk');
  assert.equal(m.subtitle, 'And "Other" Problems');
  assert.deepEqual(m.author, ['Jane Doe', 'John Roe']);
  assert.deepEqual(m.institute, ['One', 'Two']);
  assert.equal(m.date, undefined);
  assert.equal(m.lang, undefined);
  assert.equal(m.aspectratio, '169');
  assert.equal(m['short-institute'], null);
  assert.equal(m.empty, '');
  assert.equal(m['header-includes'], '\\usepackage{x}\n\n\\usepackage{y}');
  for (const v of ['true', 'yes', 'On', '1', 'typo']) assert.equal(asBool(v), true, v);
  for (const v of ['false', 'No', 'off', '0', '', null, undefined]) assert.equal(asBool(v), false, String(v));
});

test('frames: headings, breaks, a slide\'s own block, setext; sections; content before the first heading', () => {
  const deck = [
    'before the first heading', // 0
    '', // 1
    '# One {.fragile #one}', // 2
    'text', // 3
    '', // 4
    '---', // 5
    '', // 6
    'untitled', // 7
    '', // 8
    '# Part II {.section}', // 9
    '', // 10
    '===', // 11
    'title: From a **block**', // 12
    'label: blk', // 13
    'options: [t]', // 14
    '---', // 15
    '', // 16
    '', // 17
    'Under a paragraph', // 18
    '---', // 19
    '', // 20
    'Setext', // 21
    '======', // 22
    '', // 23
    '===', // 24
    'just: prose', // 25
    '---', // 26
    '', // 27
    '# {.plain}', // 28
    'plain', // 29
  ].join('\n');
  const s = slides(renderDeck(deck));
  assert.deepEqual(s.map((x) => x.line), [0, 2, 5, 9, 11, 21, 28]);
  assert.equal(s[0].title, null);
  assert.equal(s[1].title, 'One');
  assert.match(s[1].body, /text/);
  assert.equal(s[2].title, null);
  assert.match(s[2].body, /untitled/);
  assert.match(s[3].cls, /jb-sectionpage/);
  assert.match(s[3].body, /Part II/);
  assert.equal(s[4].title, 'From a <strong>block</strong>');
  assert.match(s[4].cls, /jb-t\b/);
  // a --- under a paragraph is a (level 2) setext heading in the frame, not a break
  assert.match(s[4].body, /<h2[^>]*>.*Under a paragraph/);
  assert.equal(s[5].title, 'Setext');
  // a === block naming nothing a slide knows is text, and its --- a break
  assert.match(s[5].body, /just: prose/);
  assert.match(s[6].cls, /jb-plain/);
  assert.doesNotMatch(s[6].body, /jb-frametitle|jb-footline/);
  const html = renderDeck(deck);
  assert.match(html, /<section class="jb-frame" data-line="2" id="user-content-one">/);
  assert.match(html, /id="user-content-blk"/);
  assert.deepEqual([...deckLabels(deck)].sort(), ['blk', 'one']);
});

test('the title page, the outline, the slides\' shape and type', () => {
  const deck = "---\ntitle: 'Lecture 7\\\\The Rules'\nsubtitle: '**bold** $x_1$'\nauthor: [A, B]\ndate: today\ntoc: true\naspectratio: 169\nfontsize: 10pt\ntheme: Madrid\n---\n# Intro {.section}\n# F\nx\n# Sub {.subsection}\n";
  const html = renderDeck(deck);
  assert.match(html, /<div class="jb-deck jb-ar-169 jb-fs-10 jb-bar" data-jb-ratio="1.7778">/);
  const s = slides(html);
  assert.match(s[0].cls, /jb-titlepage/);
  assert.match(s[0].body, /<div class="jb-title">Lecture 7<br>The Rules<\/div>/);
  assert.match(s[0].body, /<strong>bold<\/strong> <span class="jb-math"[^>]*><i>x<\/i><sub>1<\/sub><\/span>/);
  assert.match(s[0].body, /<div class="jb-author"><span>A<\/span><span>B<\/span><\/div>/);
  assert.match(s[0].body, /jb-infolines/);
  assert.equal(s[1].title, 'Outline');
  assert.match(s[1].body, /<li>Intro<\/li><li class="jb-sub">Sub<\/li>/);
  // no title: no title page; titlepage: false, none either; default shape 4:3 at 11pt
  assert.doesNotMatch(renderDeck('# a\nb'), /jb-titlepage/);
  assert.doesNotMatch(renderDeck('---\ntitle: x\ntitlepage: false\n---\n# a\n'), /jb-titlepage/);
  assert.match(renderDeck('# a'), /class="jb-deck jb-ar-43 jb-fs-11"/);
  // an unclosed block is no metadata at all
  assert.doesNotMatch(renderDeck('---\ntitle: x\n\n# a\n'), /jb-titlepage/);
  // section-titles: false: no separator slide, a mark in its place
  assert.match(renderDeck('---\nsection-titles: false\n---\n# S {.section}\n'), /class="jb-sectionmark" data-line="3">section: S</);
});

test('directives: columns, blocks, theorem-likes, notes, overlays, anything else', () => {
  const deck = [
    '# F',
    '@columns',
    '@column 0.4',
    '@block Results **so far**',
    'inside',
    '@column {0.6\\textwidth}',
    '@alertblock{Careful \\emph{now}}',
    'alert',
    '@end columns',
    '@theorem[Pumping lemma]',
    'For every **regular** language',
    '@end theorem',
    '@proof',
    'Obvious.',
    '@end',
    '@note',
    'remember',
    '@end note',
    '@only<2->',
    'later',
    '@end only',
    '@onlyenv<3> [x]',
    'mine',
    '@end',
    '@center',
    'centred',
    '# G',
    'after',
  ].join('\n');
  const html = renderDeck(deck);
  assert.match(html, /<div class="jb-columns" data-line="1"><div class="jb-column" data-jb-width="40%" data-line="2">/);
  // a sibling @column closes the one before and what is open in it
  assert.match(html, /<div class="jb-column" data-jb-width="60%" data-line="5">/);
  assert.match(html, /<div class="jb-block jb-plainblock" data-line="3"><div class="jb-blocktitle">Results <strong>so far<\/strong><\/div>/);
  assert.match(html, /<div class="jb-block jb-alertblock" data-line="6"><div class="jb-blocktitle">Careful <em>now<\/em><\/div>/);
  assert.match(html, /<div class="jb-blocktitle">Theorem \(Pumping lemma\)<\/div>/);
  assert.match(html, /<div class="jb-blocktitle">Proof\.<\/div><div class="jb-blockbody"><p data-line="13">Obvious\.<\/p><span class="jb-qed"/);
  assert.match(html, /<div class="jb-note" data-line="15"><span class="jb-tag">note<\/span><p data-line="16">remember<\/p><\/div>/);
  assert.match(html, /<div class="jb-overlay" data-line="18"><span class="jb-tag">only&lt;2-&gt;<\/span><p data-line="19">later<\/p>/);
  assert.match(html, /<div class="jb-overlay" data-line="21"><span class="jb-tag">onlyenv&lt;3&gt; \[x\]<\/span><p data-line="22">mine<\/p>/);
  assert.match(renderDeck('# F\n@mything<2> [opt]{arg}\nx\n@end'), /<div class="jb-env" data-line="1"><span class="jb-tag">mything&lt;2&gt; \[opt\]\{arg\}<\/span><p data-line="2">x<\/p><\/div>/);
  // a heading closes whatever is open
  const s = slides(html);
  assert.equal(s.length, 2);
  assert.match(s[0].body, /<div class="jb-center" data-line="24"><p data-line="25">centred<\/p><\/div>/);
  assert.match(s[1].body, /after/);
  // a --- in a directive is a rule, not a new frame
  assert.equal(slides(renderDeck('# a\n@block x\none\n\n---\n\ntwo\n@end\n')).length, 1);
});

test('@if / @ifnot / @else and a slide\'s if: / ifnot: follow the metadata; what is left out is marked', () => {
  const deck = (handout) => `---\nhandout: ${handout}\n---\n# F\n@if handout\nfull\n@else\nshort\n@end if\n@ifnot handout\nscreen\n@end\n\n===\ntitle: Screen only\nifnot: handout\n---\n\nx\n`;
  const screen = renderDeck(deck('false'));
  assert.match(screen, /<div class="jb-skipped"><span class="jb-tag">not in this build: @if handout<\/span><p data-line="5">full<\/p><\/div><p data-line="7">short<\/p>/);
  assert.match(screen, /<p data-line="10">screen<\/p>/);
  assert.doesNotMatch(screen, /jb-excluded/);
  const handout = renderDeck(deck('yes'));
  assert.match(handout, /<p data-line="5">full<\/p><div class="jb-skipped"><span class="jb-tag">not in this build: @else of @if handout<\/span><p data-line="7">short<\/p>/);
  assert.match(handout, /<div class="jb-skipped"><span class="jb-tag">not in this build: @ifnot handout<\/span><p data-line="10">screen/);
  assert.match(handout, /<section class="jb-frame jb-excluded" data-line="13"><div class="jb-tag jb-excluded-tag">not in this build \(ifnot: handout\)<\/div>/);
});

test('jimbeamer\'s Markdown: highlight, spans, ties, strikethrough, quotes, dashes, lettered lists, images', () => {
  const html = renderDeck([
    '# F',
    '* users try ==**input vectors**==, a == b stays',
    '* ~~trying every input~~ is hopeless, ~~Fig.~1~~ notwithstanding; Fig.~2',
    '* [not true]{.hlrd}, [two]{.hlbl .hlgr}, [mine]{.mymacro}',
    '* "quoted" and 10" -- en --- em, `code "as" -- is ~x~`',
    '* [a link](https://x.example/a~b--c"d)',
    '',
    '(a) first',
    '(b) second',
    '',
    '(iv) four',
    '(v) five',
    '',
    'B) upper',
    '',
    '![A **captioned** figure](f.png){width=0.4}',
    '',
    'an inline ![](g.png){height=0.5 width=30mm} image',
  ].join('\n'));
  assert.match(html, /users try <span class="jb-hl jb-c-blue"><strong>input vectors<\/strong><\/span>, a == b stays/);
  assert.match(html, /<del>trying every input<\/del> is hopeless, <del>Fig.\u00a01<\/del> notwithstanding; Fig.\u00a02/);
  assert.match(html, /<span class="jb-hl jb-c-red">not true<\/span>, <span class="jb-hl jb-c-blue"><span class="jb-hl jb-c-green">two<\/span><\/span>/);
  assert.match(html, /<code class="jb-tex">\\mymacro\{<\/code>mine<code class="jb-tex">\}<\/code>/);
  assert.match(html, /\u201cquoted\u201d and 10\u201d \u2013 en \u2014 em, <code>code &quot;as&quot; -- is ~x~<\/code>/);
  assert.match(html, /href="https:\/\/x.example\/a~b--c%22d"/);
  assert.match(html, /<ol class="jb-ol-lower-alpha" data-line="7">\n<li data-line="7">first<\/li>\n<li data-line="8">second<\/li>/);
  assert.match(html, /<ol class="jb-ol-lower-roman" data-line="10" start="4">/);
  assert.match(html, /<ol class="jb-ol-upper-alpha" data-line="13" start="2">/);
  assert.match(html, /<figure class="jb-figure" data-line="15"><img src="f.png" alt="A captioned figure" data-jb-width="40%"><figcaption>A captioned figure<\/figcaption><\/figure>/);
  assert.match(html, /<img src="g.png" alt="" data-jb-height="\d+(\.\d+)?cqw" data-jb-width="23.44cqw"> image/);
  assert.doesNotMatch(html, /[\uE000\uE001]/);
});

test('raw LaTeX: macros, maths in four spellings, environments; what is not known shown as written', () => {
  const html = renderDeck([
    '# F',
    'a $p \\land \\lnot q$ and \\(x_1\\) and $$y^2$$ and $a *b* c$',
    '\\[ \\frac{n}{2} \\leq \\alpha \\]',
    '',
    '\\textbf{bold} \\emph{it} \\alert{red} \\hlgr{green} \\textcolor{red}{also} \\url{https://e.example} \\href{https://e.example}{there}',
    '\\foo{bar}[baz] \\ldots{} \\LaTeX{} Strej\\v{c}ek na\\"ive \\% 100',
    '',
    '\\begin{align}',
    '  x &= y \\\\',
    '  z &\\neq w',
    '\\end{align}',
    '',
    '\\begin{tabular}{|l|c|}',
    '  \\hline',
    '  $a_1$ & \\texttt{b} \\\\',
    '  \\multicolumn{2}{c}{wide} \\\\',
    '\\end{tabular}',
    '',
    '\\begin{itemize}',
    '  \\item one',
    '  \\item[$\\star$] two',
    '\\end{itemize}',
    '',
    '\\begin{verbatim}',
    '# not a heading',
    '\\end{verbatim}',
    '',
    '\\begin{tikzpicture}',
    '  \\draw (0,0) -- (1,1);',
    '\\end{tikzpicture}',
    '',
    '```latex',
    '\\begin{align} $x$ \\end{align}',
    '```',
  ].join('\n'));
  assert.match(html, /<span class="jb-math" title="\$p \\land \\lnot q\$"><i>p<\/i> ∧ ¬ <i>q<\/i><\/span>/);
  assert.match(html, /<span class="jb-math" title="\$x_1\$"><i>x<\/i><sub>1<\/sub><\/span>/);
  assert.match(html, /<div class="jb-math jb-math-display" title="y\^2"><i>y<\/i><sup>2<\/sup><\/div>/);
  assert.match(html, /title="\$a \*b\* c\$"><i>a<\/i> ∗<i>b<\/i>∗ <i>c<\/i>/);
  assert.match(html, /<div data-line="2" class="jb-math jb-math-display" title="\\frac\{n\}\{2\} \\leq \\alpha"><span class="jb-frac"><span><i>n<\/i><\/span><span>2<\/span><\/span> ≤ α<\/div>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>it<\/em>/);
  assert.match(html, /<span class="jb-alert">red<\/span>/);
  assert.match(html, /<span class="jb-hl jb-c-green">green<\/span>/);
  assert.match(html, /<span class="jb-hl jb-c-red">also<\/span>/);
  assert.match(html, /<a href="https:\/\/e.example">https:\/\/e.example<\/a>/);
  assert.match(html, /<a href="https:\/\/e.example">there<\/a>/);
  assert.match(html, /<code class="jb-tex" title="LaTeX this page does not draw">\\foo\{bar\}<\/code>\[baz\] … LaTeX Strejček naïve % 100/);
  assert.match(html, /<div data-line="7" class="jb-math jb-math-display" title="\\begin\{align\}/);
  assert.match(html, /<table data-line="12" class="jb-table"><tbody><tr><td><span class="jb-math"[^>]*><i>a<\/i><sub>1<\/sub><\/span><\/td><td><code class="jb-tt">b<\/code><\/td><\/tr><tr><td colspan="2">wide<\/td><\/tr><\/tbody><\/table>/);
  assert.match(html, /<ul data-line="18" class="jb-list"><li>one<\/li><li class="jb-labelled"><span class="jb-itemlabel"><span class="jb-math"[^>]*>⋆<\/span><\/span> two<\/li><\/ul>/);
  assert.match(html, /<pre data-line="23" class="jb-verbatim"><code># not a heading<\/code><\/pre>/);
  assert.match(html, /<pre data-line="27" class="jb-latex"[^>]*><code><span class="pl-k">\\begin<\/span>\{tikzpicture\}/);
  // in a fence it is code
  assert.match(html, /<pre data-line="31" lang="latex"><code class="language-latex">\\begin\{align\} \$x\$ \\end\{align\}\n<\/code><\/pre>/);
  assert.equal(slides(html).length, 1, 'a # in a verbatim environment is no heading');
});

test('pauses: a marker where the next overlay starts, in a list or between blocks', () => {
  const html = renderDeck('# F\n* one\n\\pausex\n* two\n  \\pause\n\npara\n\n\\pausex\n\nmore\n');
  assert.match(html, /<li data-line="1">one\n<span class="jb-pause-mark"[^>]*>pause<\/span><\/li>/);
  assert.match(html, /<li data-line="3">two\n<span class="jb-pause-mark"/);
  assert.match(html, /<div data-line="8" class="jb-pause"/);
  assert.match(html, /<p data-line="10">more<\/p>/);
});

test('comments and the preamble: % lines taken out (a list goes on), @preamble not on a slide', () => {
  const html = renderDeck([
    '@preamble', // 0
    '\\usepackage{tikz}', // 1
    '% still LaTeX', // 2
    '@end preamble', // 3
    '# F', // 4
    '* a', // 5
    '% a note to self', // 6
    '* b', // 7
    '', // 8
    '```matlab', // 9
    '% a Matlab comment', // 10
    '```', // 11
    '@preamble', // 12
    'unclosed', // 13
    '# G', // 14
  ].join('\n'));
  assert.doesNotMatch(html, /tikz|still LaTeX|note to self|unclosed/);
  assert.match(html, /<ul data-line="5">\n<li data-line="5">a<\/li>\n<li data-line="7">b<\/li>\n<\/ul>/);
  assert.match(html, /% a Matlab comment/);
  assert.equal(slides(html).length, 2, 'a heading ends an unclosed @preamble');
});

test('every slide and every top-level block in it carries its source line', () => {
  const deck = [
    '---', 'title: T', '---', '', '# One', '', '* a', '* b', '', '@block x', 'in', '@end', '', '```', 'code', '```',
    '', '# Two', '', '1. x', '2. y', '', '- [ ] task',
  ];
  const html = renderDeck(deck.join('\n'));
  const lines = [...html.matchAll(/data-line="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual([...new Set(lines)], [0, 4, 6, 7, 9, 10, 13, 17, 19, 20, 22]);
  for (const l of lines) assert.ok(l === 0 || deck[l].trim(), `line ${l} is blank`);
  // a task box ticks the line it is on
  assert.match(html, /<input type="checkbox" class="task-list-item-checkbox" data-line="22" disabled>/);
});

test('jimbeamer\'s README example and its test deck render without leaking placeholders', () => {
  const readme = "---\ntitle: 'How to Give a Talk'\nsubtitle: 'And Other Unsolved Problems'\nauthor: 'Jane Doe'\ntoc: true\ntheme: Madrid\n---\n\n# The rules\n\n* keep every slide to **one** idea\n* and every idea to $n \\leq 3$ bullets\n\n@theorem[Murphy's law]\nFor every demo of length $t$, the *interesting* failure happens at $t+1$.\n@end theorem\n";
  const html = renderDeck(readme);
  const s = slides(html);
  assert.deepEqual(s.map((x) => x.title ?? '-'), ['-', 'Outline', 'The rules']);
  assert.match(s[2].body, /<i>n<\/i> ≤ 3/);
  assert.match(s[2].body, /Theorem \(Murphy’s law\)/);
  assert.doesNotMatch(html, /[\uE000\uE001]|@theorem|@end/);
});

test('frame labels are anchors: a link to one is not broken', () => {
  const deck = '# A {#intro}\n\n===\ntitle: B\nlabel: growth\n---\n\nsee [a](#intro), [b](#growth), [c](#nowhere)';
  const broken = brokenLinks(deck, 'talk.md', [], { labels: deckLabels(deck) });
  assert.deepEqual(broken.map((b) => b.url), ['#nowhere']);
  assert.equal(brokenLinks(deck, 'talk.md', []).length, 3);
});

// ---- safety

const TAGS = new Set(('a b blockquote br code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img input '
  + 'li ol p pre section span strong sub sup table tbody td th thead tr u ul abbr bdi bdo caption cite col colgroup dfn '
  + 'ins kbd mark picture q rp rt ruby s samp small source strike summary details tfoot tt var wbr svg path').split(' '));
const ATTRS = new Set(('abbr align alt border cite class colspan datetime dir height href hreflang id lang media '
  + 'name open rowspan scope span src srcset start summary title type valign width checked disabled reversed '
  + 'viewbox d fill aria-hidden aria-label role data-line data-path rel target data-jb-width data-jb-height data-jb-ratio').split(' '));
const TAG = /^<\/?([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:="[^"<>]*")?)*)\s*\/?>/;
const ATTR = /\s+([a-z-]+)(?:="([^"]*)")?/g;

function problems(html) {
  const out = [];
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i + 1)) {
    const m = html.slice(i).match(TAG);
    if (!m) { out.push(`stray "<" at ${i}: ${html.slice(i, i + 40)}`); continue; }
    if (!TAGS.has(m[1])) out.push(`tag <${m[1]}>`);
    for (const [, name, raw = ''] of m[2].matchAll(ATTR)) {
      if (!ATTRS.has(name)) out.push(`attribute ${name} on <${m[1]}>`);
      const value = raw.replace(/&(amp|quot|lt|gt|#\d+|#x[0-9a-f]+);/gi, (_, e) => ({ amp: '&', quot: '"', lt: '<', gt: '>' })[e]
        ?? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));
      if (['href', 'src', 'cite'].includes(name)) {
        const u = value.replace(/[\u0000- \u007f]/g, '').toLowerCase();
        if (/^(javascript|vbscript|file):/.test(u) || (u.startsWith('data:') && !/^data:image\/(png|gif|jpe?g|webp|avif|bmp)[;,]/.test(u))) out.push(`${name}="${value}"`);
      }
      if (name.startsWith('data-jb-') && !/^\d+(\.\d+)?(%|cqw|em)$|^\d+\.\d+$/.test(value)) out.push(`${name}="${value}"`);
    }
  }
  return out;
}

test('the checker notices unsafe output', () => {
  assert.notDeepEqual(problems('<img src="x" onerror="y">'), []);
  assert.notDeepEqual(problems('<a href="javascript:x">'), []);
  assert.notDeepEqual(problems('<div data-jb-width="1px;background:url(x)">'), []);
  assert.deepEqual(problems(renderDeck('# a\n![x](y.png){width=0.5}')), []);
});

// Every known XSS vector, put wherever a deck takes text: the body, a title, metadata, a
// directive's argument, a span, a highlight, a macro's argument, maths, a table cell, a column.
const PLACES = [
  (v) => `# F\n${v}`,
  (v) => `# ${v}`,
  (v) => `---\ntitle: '${v.replace(/'/g, "''").replace(/\n/g, ' ')}'\nauthor: "${v.replace(/["\\]/g, '').replace(/\n/g, ' ')}"\n---\n# F`,
  (v) => `---\ntitle: '\\textbf{${v.replace(/'/g, "''").replace(/\n/g, ' ')}}'\n---\n`,
  (v) => `# F\n@block ${v.replace(/\n/g, ' ')}\nx\n@end`,
  (v) => `# F\n@theorem[${v.replace(/\n/g, ' ')}]\nx\n@end`,
  (v) => `# F\n@${v.replace(/\n/g, ' ')}\nx\n@end`,
  (v) => `# F\n[${v.replace(/\n/g, ' ')}]{.hlrd}`,
  (v) => `# F\n==${v.replace(/\n/g, ' ')}==`,
  (v) => `# F\n\\textbf{${v}} \\foo{${v}} \\href{${v}}{x} \\url{${v}} \\includegraphics[width=${v}]{${v}}`,
  (v) => `# F\n$${v.replace(/\n/g, ' ')}$ \\(${v.replace(/\n/g, ' ')}\\)\n\n\\[${v.replace(/\n/g, ' ')}\\]`,
  (v) => `# F\n\\begin{tabular}{ll}\n${v} & \\multicolumn{2}{c}{${v}} \\\\\n\\end{tabular}`,
  (v) => `# F\n\\begin{itemize}\n\\item[${v}] ${v}\n\\end{itemize}\n\\begin{center}${v}\\end{center}\n\\begin{foo}${v}\\end{foo}`,
  (v) => `# F\n@columns\n@column {${v.replace(/\n/g, ' ')}}\nx\n@end`,
  (v) => `# F\n![${v.replace(/\n/g, ' ')}](${v.replace(/[\s()]/g, '')}){width=${v.replace(/\s/g, '')}}`,
  (v) => `===\ntitle: ${v.replace(/\n/g, ' ')}\nlabel: ${v.replace(/\s/g, '')}\n---\nx`,
  (v) => `# F {#${v.replace(/[^\w-]/g, '')}}\n(a) ${v}`,
];

test('neutralised: every XSS vector in every place a deck takes text', () => {
  const failures = [];
  for (const v of VECTORS) {
    for (let p = 0; p < PLACES.length; p++) {
      const html = renderDeck(PLACES[p](v));
      const bad = problems(html);
      if (bad.length) failures.push(`${JSON.stringify(v).slice(0, 60)} at ${p}: ${bad.join(', ')}`);
    }
  }
  assert.deepEqual(failures, []);
});

test('a link or an image from LaTeX: no javascript:, relative ones resolved like Markdown\'s', () => {
  const opts = { resolveLink: (u) => `#repo=o/n&path=${u}`, resolveImage: (u) => ({ src: `https://raw.example/${u}`, path: u }) };
  const html = renderDeck('# F\n\\href{javascript:alert(1)}{x} \\url{docs/a.md} \\includegraphics[width=0.5\\textwidth]{img/a.png} \\includegraphics{javascript:x}', opts);
  assert.doesNotMatch(html, /href="javascript|src="javascript/i);
  assert.match(html, /<a href="#repo=o\/n&amp;path=docs\/a.md">docs\/a.md<\/a>/);
  assert.match(html, /<img src="https:\/\/raw.example\/img\/a.png" alt="img\/a.png" data-path="img\/a.png" data-jb-width="50%">/);
});

// ---- time

test('linear time: a long deck, and inputs built to make a careless scanner quadratic', () => {
  const frame = (k) => `# Slide ${k} {.fragile #s${k}}\n* a $x_${k}$ ==b== [c]{.hlrd} \\textbf{d} "e" -- f\n\\pausex\n* \`g\` ~~h~~ i~j\n\n@columns\n@column 0.5\n\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}\n@column 0.5\n@block T\n$$\\sum_i i$$\n@end\n@end columns\n`;
  const big = Array.from({ length: 1500 }, (_, k) => frame(k)).join('\n');
  let t = performance.now();
  const html = renderDeck(big);
  const ms = performance.now() - t;
  assert.equal(slides(html).length, 1500);
  assert.ok(ms < 4000, `a 1,500-slide deck took ${ms} ms`);
  const n = 30000;
  for (const evil of [
    '==a '.repeat(n), '$a '.repeat(n), '[a]'.repeat(n), '[a'.repeat(n), '\\foo{'.repeat(n), '{'.repeat(n), '`a '.repeat(n),
    '~~a '.repeat(n), '"'.repeat(n), '-- '.repeat(n), '\\('.repeat(n), '@x\n'.repeat(n / 10), '\\begin{x}\n'.repeat(n / 10),
    '(a) x\n'.repeat(n / 10), '![a](b){'.repeat(n / 10), '\\textbf{\\emph{'.repeat(n / 10), '$\\frac{'.repeat(n / 10) + '$',
  ]) {
    t = performance.now();
    renderDeck(`# F\n${evil}`);
    const took = performance.now() - t;
    assert.ok(took < 3000, `${JSON.stringify(evil.slice(0, 12))}… took ${took} ms`);
  }
});
