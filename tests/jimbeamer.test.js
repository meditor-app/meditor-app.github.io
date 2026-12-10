import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderDeck, themeLook, parseMeta, deckLabels, asBool, aspectRatio, babelLanguage, highlightLevels, documentClass, jimbeamerOutline } from '../src/jimbeamer.js';
import { isDeck, looksLikeDeck, isMarkdown, fileLanguage } from '../src/filetypes.js';
import { brokenLinks } from '../src/linkassist.js';
import { VECTORS, withoutOwnMath } from './xss-vectors.js';
import { assertLinear } from './timing.js';
import { macroEnd } from '../src/texmacros.js';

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
  // a document (documentclass: article) is told the same way: by what only jimbeamer has
  assert.ok(isDeck('notes.md', '---\ndocumentclass: article\n---\n@abstract\nx\n@end abstract\n# A\n'));
  assert.ok(isDeck('notes.jimd', '---\ndocumentclass: article\n---\n# A\n'));
  assert.ok(!isDeck('paper.md', '---\ndocumentclass: article\n---\n# A\n\ntext\n'), 'pandoc reads that key too');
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
  assert.match(html, /<div class="jb-deck jb-ar-169 jb-fs-10 jb-theme-madrid jb-inner-rounded jb-outer-infolines jb-cpal-whale jb-ctl-whale jb-cblk-orchid jb-bar jb-tlbox jb-blkbox jb-shadow" data-jb-ratio="1.7778">/);
  const s = slides(html);
  assert.match(s[0].cls, /jb-titlepage/);
  assert.match(s[0].body, /<div class="jb-title">Lecture 7<br>The Rules<\/div>/);
  assert.match(s[0].body, /<strong>bold<\/strong> <span class="jb-math"[^>]*><math><semantics><mrow><msub><mi class="jb-v" mathvariant="normal">x<\/mi><mn>1<\/mn><\/msub><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/span>/);
  assert.match(s[0].body, /<div class="jb-author"><span>A<\/span><span>B<\/span><\/div>/);
  // infolines: author (institute) | title | date, and the slide's number out of how many (the
  // separator slides, plain and unnumbered, not among them)
  assert.match(s[0].body, /<div class="jb-footline jb-infolines"><span>A, B<\/span><span>Lecture 7<br>The Rules<\/span><span>today<span class="jb-num">1 \/ 3<\/span><\/span><\/div>/);
  assert.equal(s[1].title, 'Outline');
  assert.match(s[1].body, /<li>Intro<\/li><li class="jb-sub">Sub<\/li>/);
  // no title: no title page; titlepage: false, none either; default shape 4:3 at 11pt
  assert.doesNotMatch(renderDeck('# a\nb'), /jb-titlepage/);
  assert.doesNotMatch(renderDeck('---\ntitle: x\ntitlepage: false\n---\n# a\n'), /jb-titlepage/);
  assert.match(renderDeck('# a'), /class="jb-deck jb-ar-43 jb-fs-11 jb-theme-default jb-inner-default jb-outer-default"/);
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
  // (the widths of the text's, 108 mm, as the slide's, 128 mm: beamer spreads columns across it)
  assert.match(html, /<div class="jb-columns" data-line="1"><div class="jb-column" data-jb-width="33.75cqw" data-line="2">/);
  // a sibling @column closes the one before and what is open in it
  assert.match(html, /<div class="jb-column" data-jb-width="50.63cqw" data-line="5">/);
  assert.match(html, /<div class="jb-block jb-plainblock" data-line="3"><div class="jb-blocktitle">Results <strong>so far<\/strong><\/div>/);
  assert.match(html, /<div class="jb-block jb-alertblock" data-line="6"><div class="jb-blocktitle">Careful <em>now<\/em><\/div>/);
  assert.match(html, /<div class="jb-blocktitle">Theorem \(Pumping lemma\)<\/div>/);
  assert.match(html, /<div class="jb-blocktitle">Proof\.<\/div><div class="jb-blockbody"><p data-line="13">Obvious\.<\/p><span class="jb-qed"/);
  assert.match(html, /<div class="jb-note" data-line="15"><span class="jb-tag">note<\/span><p data-line="16">remember<\/p><\/div>/);
  assert.match(html, /<div class="jb-overlay" data-line="18" data-jb-mode="only" data-jb-ov="2-"><span class="jb-tag jb-ovtag">only&lt;2-&gt;<\/span><p data-line="19">later<\/p>/);
  assert.match(html, /<div class="jb-overlay" data-line="21" data-jb-mode="only" data-jb-ov="3"><span class="jb-tag jb-ovtag">onlyenv&lt;3&gt; \[x\]<\/span><p data-line="22">mine<\/p>/);
  assert.match(renderDeck('# F\n@mything<2> [opt]{arg}\nx\n@end'), /<div class="jb-env" data-line="1"><span class="jb-tag">mything&lt;2&gt; \[opt\]\{arg\}<\/span><p data-line="2">x<\/p><\/div>/);
  // a heading closes whatever is open
  const s = slides(html);
  assert.equal(s.length, 2);
  assert.match(s[0].body, /<div class="jb-center" data-line="24"><p data-line="25">centred<\/p><\/div>/);
  assert.match(s[1].body, /after/);
  // a --- break starts a slide, closing what is open (jimbeamer 0.5); in a list item it is a rule
  const broken = slides(renderDeck('# a\n@block x\none\n\n---\n\ntwo\n@end\n'));
  assert.equal(broken.length, 2);
  assert.match(broken[0].body, /<div class="jb-block jb-plainblock" data-line="1">.*<p data-line="2">one<\/p><\/div><\/div><\/div>/s);
  assert.match(broken[1].body, /<p data-line="6">two<\/p>/);
  assert.equal(slides(renderDeck('# a\n* item\n  @block T\n  a\n\n  ---\n\n  b\n  @end block\n')).length, 1);
  assert.equal(slides(renderDeck('# a\n@block T\nheading\n---\nmore\n@end block\n')).length, 1, 'a setext underline is no break');
  // @note and its kin: text on the line is where their content begins; [options] are LaTeX's
  const cmd = renderDeck('# F\n@note remember **this**\nand more\n@end\n@alert mind the gap\n@end\n@only<2> later\n@end\n@note[item]\nx\n@end\n');
  assert.match(cmd, /<div class="jb-note" data-line="1"><span class="jb-tag">note<\/span><p data-line="1">remember <strong>this<\/strong>\nand more<\/p><\/div>/);
  assert.match(cmd, /<div class="jb-alert" data-line="4"><p data-line="4">mind the gap<\/p><\/div>/);
  assert.match(cmd, /<div class="jb-overlay" data-line="6" data-jb-mode="only" data-jb-ov="2"><span class="jb-tag jb-ovtag">only&lt;2&gt;<\/span><p data-line="6">later<\/p><\/div>/);
  assert.match(cmd, /<div class="jb-note" data-line="8"><span class="jb-tag">note\[item\]<\/span><p data-line="9">x<\/p><\/div>/);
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
  assert.match(html, /<figure class="jb-figure" data-line="15"><img src="f.png" alt="A captioned figure" data-jb-width="40%"><figcaption><span class="jb-figlabel">Figure:<\/span> A captioned figure<\/figcaption><\/figure>/);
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
  // maths is MathML (texmath.js), its TeX in the tooltip
  assert.match(html, /<span class="jb-math" title="\$p \\land \\lnot q\$"><math><semantics><mrow><mi class="jb-v" mathvariant="normal">p<\/mi><mo [^>]*>∧<\/mo><mi>¬<\/mi><mi class="jb-v" mathvariant="normal">q<\/mi><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/span>/);
  assert.match(html, /<span class="jb-math" title="\$x_1\$"><math><semantics><mrow><msub><mi class="jb-v" mathvariant="normal">x<\/mi><mn>1<\/mn><\/msub><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/span>/);
  assert.match(html, /<div class="jb-math jb-math-display" title="y\^2"><math display="block"><semantics><mrow><msup><mi class="jb-v" mathvariant="normal">y<\/mi><mn>2<\/mn><\/msup><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/div>/);
  assert.match(html, /title="\$a \*b\* c\$"><math><semantics><mrow><mi class="jb-v" mathvariant="normal">a<\/mi><mo [^>]*>∗<\/mo><mi class="jb-v" mathvariant="normal">b<\/mi><mo [^>]*>∗<\/mo><mi class="jb-v" mathvariant="normal">c<\/mi>/);
  assert.match(html, /<div data-line="2" class="jb-math jb-math-display" title="\\frac\{n\}\{2\} \\leq \\alpha"><math display="block"><semantics><mrow><mfrac><mi class="jb-v" mathvariant="normal">n<\/mi><mn>2<\/mn><\/mfrac><mo [^>]*>≤<\/mo><mi>α<\/mi><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/div>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>it<\/em>/);
  assert.match(html, /<span class="jb-alert">red<\/span>/);
  assert.match(html, /<span class="jb-hl jb-c-green">green<\/span>/);
  assert.match(html, /<span class="jb-hl jb-c-red">also<\/span>/);
  assert.match(html, /<a href="https:\/\/e.example">https:\/\/e.example<\/a>/);
  assert.match(html, /<a href="https:\/\/e.example">there<\/a>/);
  assert.match(html, /<code class="jb-tex" title="LaTeX this page does not draw">\\foo\{bar\}<\/code>\[baz\] … LaTeX Strejček naïve % 100/);
  assert.match(html, /<div data-line="7" class="jb-math jb-math-display jb-numbered-rows" title="\\begin\{align\}[^"]*"><math display="block"><semantics><mrow><mtable class="tex-aligned tex-numbered" displaystyle="true"><mtr><mtd class="tex-eqpad"><\/mtd><mtd [^>]*><mi class="jb-v" mathvariant="normal">x<\/mi><\/mtd><mtd [^>]*><mo [^>]*>=<\/mo><mi class="jb-v" mathvariant="normal">y<\/mi><\/mtd><mtd [^>]*><mtext>\(1\)<\/mtext><\/mtd><\/mtr><mtr><mtd class="tex-eqpad"><\/mtd><mtd [^>]*><mi class="jb-v" mathvariant="normal">z<\/mi><\/mtd><mtd [^>]*><mo [^>]*>≠<\/mo><mi class="jb-v" mathvariant="normal">w<\/mi><\/mtd><mtd [^>]*><mtext>\(2\)<\/mtext><\/mtd><\/mtr><\/mtable><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/div>/);
  assert.match(html, /<table data-line="12" class="jb-table jb-tabular"><tbody><tr class="jb-hl"><td class="jb-vl jb-vr"><span class="jb-math"[^>]*><math><semantics><mrow><msub><mi class="jb-v" mathvariant="normal">a<\/mi><mn>1<\/mn><\/msub><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/span><\/td><td class="jb-al-c jb-vr"><code class="jb-tt">b<\/code><\/td><\/tr><tr><td colspan="2" class="jb-al-c">wide<\/td><\/tr><\/tbody><\/table>/);
  assert.match(html, /<ul data-line="18" class="jb-list"><li>one<\/li><li class="jb-labelled"><span class="jb-itemlabel"><span class="jb-math"[^>]*><math><semantics><mrow><mo [^>]*>⋆<\/mo><\/mrow><annotation encoding="application\/x-tex">[^<]*<\/annotation><\/semantics><\/math><\/span><\/span> two<\/li><\/ul>/);
  assert.match(html, /<pre data-line="23" class="jb-verbatim"><code># not a heading<\/code><\/pre>/);
  assert.match(html, /<pre data-line="27" class="jb-latex"[^>]*><code><span class="pl-k">\\begin<\/span>\{tikzpicture\}/);
  // in a fence it is code (coloured as LaTeX, highlight.js)
  assert.match(html, /<pre data-line="31" lang="latex"><code class="language-latex"><span class="pl-k">\\begin<\/span>\{<span class="pl-en">align<\/span>\}<span class="pl-c1"> \$x\$ <\/span><span class="pl-k">\\end<\/span>\{<span class="pl-en">align<\/span>\}\n<\/code><\/pre>/);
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
  assert.match(s[2].body, /<mi class="jb-v" mathvariant="normal">n<\/mi><mo [^>]*>≤<\/mo><mn>3<\/mn>/);
  assert.match(s[2].body, /Theorem \(Murphy’s law\)/);
  assert.doesNotMatch(html, /[\uE000\uE001]|@theorem|@end/);
});

test('frame labels are anchors: a link to one is not broken', () => {
  const deck = '# A {#intro}\n\n===\ntitle: B\nlabel: growth\n---\n\nsee [a](#intro), [b](#growth), [c](#nowhere)';
  const broken = brokenLinks(deck, 'talk.md', [], { labels: deckLabels(deck) });
  assert.deepEqual(broken.map((b) => b.url), ['#nowhere']);
  assert.equal(brokenLinks(deck, 'talk.md', []).length, 3);
});

// ---- jimbeamer 0.5: highlights' colours and levels, footnotes, comments, aspect ratios, '!'
// (the shapes of jimbeamer's tests/test_jimbeamer.py)

test('highlights: =+= green, =-= red, a repeated sign the next level (bold), ===x== the plain one\'s', () => {
  const body = (src, meta = '') => renderDeck(`${meta ? `---\n${meta}\n---\n` : ''}# S\n${src}`).replace(/[\s\S]*<div class="jb-framebody"><p data-line="\d+">|<\/p><\/div>[\s\S]*/g, '');
  const blue = '<span class="jb-hl jb-c-blue">';
  const green = '<span class="jb-hl jb-c-green">';
  const red = '<span class="jb-hl jb-c-red">';
  assert.equal(body('=+=good== ==b== =-=bad=='), `${green}good</span> ${blue}b</span> ${red}bad</span>`);
  assert.equal(body('=+=**x**=='), `${green}<strong>x</strong></span>`);
  assert.equal(body('**=-=x==**'), `<strong>${red}x</span></strong>`);
  assert.equal(body('==+=x=='), `${blue}+=x</span>`, 'a sign only counts between the opening =s');
  // the second level adds bold, and every level above is the second
  for (const [src, out] of [['=++=x==', `${green}<strong>x</strong></span>`], ['=++++++=x==', `${green}<strong>x</strong></span>`],
    ['=--=x==', `${red}<strong>x</strong></span>`], ['===x==', `${blue}<strong>x</strong></span>`],
    ['====x==', `${blue}<strong>x</strong></span>`], ['===a\nb==', `${blue}<strong>a\nb</strong></span>`]]) {
    assert.equal(body(src), out, src);
  }
  // left alone
  for (const src of ['a =+= b ==', '`=+=x==`', '=+=unclosed', '=*=x==', '=+-=x==', '=-+=x==', 'a =++= b ==', 'a === b ==', '===x===']) {
    assert.doesNotMatch(body(src), /jb-hl/, src);
  }
  // a line of nothing but = is a setext underline or a slide block, never a highlight
  const s = slides(renderDeck('# S\n\nText\n=====\n\n===\ntitle: Block\n---\n\n===x==\n'));
  assert.deepEqual(s.map((x) => x.title), ['S', 'Text', 'Block']);
  assert.match(s[2].body, /<strong>x<\/strong>/);
  // the keys name the macros level by level: commas (or a list) between levels, spaces nesting
  assert.equal(body('=+=a== =++=b== =+++=c== =-=e==', 'highlight-plus: [hlgr, hldgr, alert textit]'),
    `${green}a</span> <span class="jb-hl jb-c-darkgreen">b</span> <span class="jb-alert"><em>c</em></span> ${red}e</span>`);
  assert.equal(body('=+=a== =++=b==', 'highlight-plus: hlgr, alert'), `${green}a</span> <span class="jb-alert">b</span>`);
  assert.equal(body('=-=a== =--=b==', 'highlight-minus: alert'), '<span class="jb-alert">a</span> <span class="jb-alert">b</span>', 'one name serves every level');
  assert.equal(body('==a==', 'highlight: hlrd'), `${red}a</span>`);
  assert.deepEqual(highlightLevels(null, 'd'), [['d']]);
  assert.deepEqual(highlightLevels(' , ', 'd'), [['d']]);
  assert.deepEqual(highlightLevels(' x , y z ', 'd'), [['x'], ['y', 'z']]);
  assert.deepEqual(highlightLevels(['x', 'y z'], 'd'), [['x'], ['y', 'z']]);
});

test('footnotes: at the foot of the slide, a mark the second time, set again on a later slide', () => {
  const html = renderDeck([
    '# One[^b]', // 0
    'Symbolic execution[^king] explores every path[^two], again[^king].', // 1
    '', // 2
    '[^king]: J. C. King, *Symbolic execution*, 1976.', // 3
    '', // 4
    '    Its second paragraph is indented.', // 5
    '[^two]: Second, on the next line.', // 6
    '[^b]: In the heading.', // 7
    '', // 8
    '# Two', // 9
    '@columns', // 10
    '@column 0.5', // 11
    'Again[^king], and [^nope].', // 12
    '@end columns', // 13
  ].join('\n'));
  const s = slides(html);
  assert.equal(s.length, 2);
  const ref = (k, id) => `<sup class="jb-fnref"><a href="#user-content-jbfn-${id ?? k}">${k}</a></sup>`;
  assert.match(s[0].body, new RegExp(`Symbolic execution${ref(1)} explores every path${ref(2)}, again${ref(1)}\\.`.replace(/[/]/g, '\\/')));
  assert.match(s[0].body, /<div class="jb-footnotes"><div class="jb-fn" id="user-content-jbfn-1"><sup class="jb-fnmark">1<\/sup> <p>J. C. King, <em>Symbolic execution<\/em>, 1976.<\/p>\n<p>Its second paragraph is indented.<\/p><\/div><div class="jb-fn" id="user-content-jbfn-2"><sup class="jb-fnmark">2<\/sup> Second, on the next line.<\/div><\/div><div class="jb-footline">/);
  // in a heading: left out (jimbeamer reports it), and its note is set at the next reference
  assert.match(s[0].title, /^One<span class="jb-error jb-leftout"[^>]*>\[\^b\]<\/span>$/);
  assert.doesNotMatch(html, /In the heading/);
  // on a later slide the note is set again, under the next number; in a column too
  assert.match(s[1].body, new RegExp(`Again${ref(3)}, and <span class="jb-error" title="footnote \\[\\^nope\\] has no definition[^"]*">\\[\\^nope\\]<\\/span>\\.`));
  assert.match(s[1].body, /<div class="jb-fn" id="user-content-jbfn-3"><sup class="jb-fnmark">3<\/sup> <p>J. C. King/);
  // a definition is no content: not above the first heading (no slide), not where it stands
  assert.equal(slides(renderDeck('[^a]: Note.\n\n# A\n\nx[^a]\n')).length, 1);
  assert.doesNotMatch(renderDeck('# A\n\nx\n\n[^a]: Note.\n'), /Note/);
  // nor in code, or where Markdown is not read
  assert.match(renderDeck('# A\n\n`x[^a]`\n\n```\n[^a]: kept\n```\n\n[^a]: Note.\n'), /<code>x\[\^a\]<\/code>[\s\S]*\[\^a\]: kept/);
  // a slide left out sets no note, and counts none
  const out = renderDeck('---\nhandout: true\n---\n===\ntitle: A\nif: !handout\n---\n\nx[^a]\n\n# B\n\ny[^a]\n\n[^a]: Note.\n');
  assert.match(slides(out)[1].body, /y<sup class="jb-fnref"><a href="#user-content-jbfn-2">1<\/a><\/sup>/);
});

test('comments: an HTML comment opening a line goes, through its -->, and a list stays whole', () => {
  for (const comment of ['<!-- note -->\n', '<!--\nnote\n-->\n', '<!-- note\n\n* not an item\n-->\n', '<!-- note\n```\n-->\n']) {
    const html = renderDeck(`# S\n\n* one\n${comment}* two\n`);
    assert.equal((html.match(/<ul/g) || []).length, 1, JSON.stringify(comment));
    assert.doesNotMatch(html, /note|not an item/);
  }
  assert.doesNotMatch(renderDeck('# S\n\n<!-- a -->dropped\n\nkept\n'), /dropped/);
  assert.match(renderDeck('# S\n\nbefore\n<!-- x -->\nafter\n'), /<p data-line="2">before\nafter<\/p>/);
  // parking the first slide leaves no blank slide behind; an unclosed one runs to the end
  assert.deepEqual(slides(renderDeck('<!--\n# Parked\n\n* p\n-->\n\n# A\n\nx\n')).map((x) => x.title), ['A']);
  const open = renderDeck('# S\n\nkept\n\n<!-- open\n\n# T\n\ngone\n');
  assert.match(open, /kept/);
  assert.doesNotMatch(open, /gone|>T</);
  // content where it is content
  assert.match(renderDeck('# S\n\n```html\n<!-- kept -->\n```\n'), /&lt;!-- kept --&gt;/);
  assert.match(renderDeck('# S\n\n\\begin{verbatim}\n<!-- kept -->\n\\end{verbatim}\n'), /&lt;!-- kept --&gt;/);
});

test('aspectratio as it is written: 169, 16:9, \'16/9\', 969 (YAML\'s base 60), 1.41:1; anything else is 4:3', () => {
  for (const [written, out] of [['169', '169'], ['16:9', '169'], ['16:10', '1610'], ['4:3', '43'], ['20:13', '2013'], ['16/9', '169'],
    ['1.41:1', '141'], ['141', '141'], [969, '169'], ['969', '169'], ['3:2', '32'], [43, '43']]) {
    assert.equal(aspectRatio(written), out, String(written));
  }
  for (const bad of ['17:9', '', null, true, '0']) assert.equal(aspectRatio(bad), null, String(bad));
  assert.match(renderDeck('---\naspectratio: 16:9\n---\n# a'), /class="jb-deck jb-ar-169 jb-fs-11 jb-theme-default jb-inner-default jb-outer-default" data-jb-ratio="1.7778"/);
  assert.match(renderDeck("---\naspectratio: '16:10'\n---\n# a"), /jb-ar-1610 .*data-jb-ratio="1.6000"/);
  assert.match(renderDeck('---\naspectratio: 17:9\n---\n# a'), /jb-ar-43 /);
});

test('lang: hyphenation and babel\'s words; @if !x and if: !x turn the question round', () => {
  assert.equal(babelLanguage('cs'), 'czech');
  assert.equal(babelLanguage('cs-CZ'), 'czech');
  assert.equal(babelLanguage('czech'), 'czech');
  assert.equal(babelLanguage('en_GB'), 'british');
  assert.equal(babelLanguage('x1'), null);
  const cs = renderDeck('---\nlang: czech\n---\n# P {.part}\n# F\n![Graf](g.png)\n');
  assert.match(cs, /<div class="jb-deck jb-ar-43 jb-fs-11 jb-theme-default jb-inner-default jb-outer-default" lang="cs"/);
  assert.match(cs, /<div class="jb-partname">Část I<\/div>/);
  assert.match(cs, /<span class="jb-figlabel">Obrázek:<\/span> Graf/);
  assert.doesNotMatch(renderDeck('# a'), /lang=/);
  const deck = (h) => `---\nhandout: ${h}\n---\n# F\n@if !handout\nscreen\n@end\n@ifnot !handout\nprint\n@end\n\n===\ntitle: S\nif: !handout\n---\n\nx\n`;
  const screen = renderDeck(deck('false'));
  assert.match(screen, /<p data-line="5">screen<\/p>/);
  assert.match(screen, /not in this build: @ifnot !handout/);
  assert.doesNotMatch(screen, /jb-excluded/);
  const print = renderDeck(deck('true'));
  assert.match(print, /not in this build: @if !handout/);
  assert.match(print, /<p data-line="8">print<\/p>/);
  assert.match(print, /<section class="jb-frame jb-excluded" data-line="11"><div class="jb-tag jb-excluded-tag">not in this build \(if: !handout\)/);
});

// ---- documents: 'documentclass: article', one long page

/** The headings of a rendered document: [{tag, cmd, line, num, title}] */
function headings(html) {
  return [...html.matchAll(/<(h\d) class="jb-h jb-(\w+)" data-line="(\d+)" id="[^"]*">([\s\S]*?)<\/\1>/g)].map(([, tag, cmd, line, inner]) => ({
    tag, cmd, line: +line, num: (inner.match(/<span class="jb-(?:secnum|partname|chaptername)">([^<]*)<\/span>/) || [])[1] ?? '', title: text(inner.replace(/<span class="jb-(?:secnum|partname|chaptername)">[^<]*<\/span>/, '')),
  }));
}

test('a document: documentclass other than beamer; headings are numbered sections, by level and class', () => {
  assert.equal(documentClass({}), 'beamer');
  assert.equal(documentClass({ documentclass: 'beamer' }), 'beamer');
  assert.equal(documentClass({ documentclass: 'article' }), 'article');
  const six = '# H1\n\n## H2\n\n### H3\n\n#### H4\n\n##### H5\n\n###### H6\n';
  const article = renderDeck(`---\ndocumentclass: article\n---\n${six}`);
  assert.match(article, /^<div class="jb-doc"><div class="jb-paper">/);
  assert.doesNotMatch(article, /jb-frame|jb-deck/);
  assert.deepEqual(headings(article).map((h) => `${h.tag} ${h.cmd} ${h.num}`), ['h2 section 1', 'h3 subsection 1.1', 'h4 subsubsection 1.1.1', 'h5 paragraph ', 'h6 subparagraph ', 'h6 subparagraph ']);
  const book = renderDeck(`---\ndocumentclass: book\n---\n${six}`);
  assert.deepEqual(headings(book).map((h) => `${h.cmd} ${h.num}`), ['chapter Chapter 1', 'section 1.1', 'subsection 1.1.1', 'subsubsection ', 'paragraph ', 'subparagraph ']);
  assert.deepEqual(headings(renderDeck('---\ndocumentclass: memoir\ntop-level: part\n---\n# A\n## B\n# C\n')).map((h) => `${h.cmd} ${h.num}`), ['part Part I', 'chapter Chapter 1', 'part Part II']);
  assert.deepEqual(headings(renderDeck('---\ndocumentclass: book\ntop-level: \\section\n---\n# A\n')).map((h) => h.cmd), ['section']);
  // numbering goes on, and resets below
  assert.deepEqual(headings(renderDeck('---\ndocumentclass: article\n---\n# A\n## a\n## b\n# B\n## c\n')).map((h) => h.num), ['1', '1.1', '1.2', '2', '2.1']);
  // attributes: a label, unnumbered, a level named outright; a frame option is ignored
  const attrs = renderDeck('---\ndocumentclass: article\n---\n# Intro {#intro}\n# Thanks {.unnumbered}\n# Appendix {.part}\n## Proofs {.chapter #proofs .unnumbered}\n# Code {.fragile}\n# Label {label=lab}\n');
  assert.deepEqual(headings(attrs).map((h) => `${h.cmd}|${h.num}|${h.title}`), ['section|1|Intro', 'section||Thanks', 'part|Part I|Appendix', 'chapter||Proofs', 'section|2|Code', 'section|3|Label']);
  assert.match(attrs, /<h2 class="jb-h jb-section" data-line="3" id="user-content-intro">/);
  assert.match(attrs, /id="user-content-proofs"/);
  assert.match(attrs, /id="user-content-lab"/);
  // setext headings are headings too; a --- break is a rule, not a slide; no slide level
  const setext = renderDeck('---\ndocumentclass: article\n---\nTitle\n=====\n\ntext\n\nSub\n---\n\nmore\n\n---\n\nafter\n');
  assert.deepEqual(headings(setext).map((h) => `${h.cmd} ${h.line} ${h.title}`), ['section 3 Title', 'subsection 8 Sub']);
  assert.match(setext, /<hr data-line="13"[^>]*>/);
  assert.match(setext, /<p data-line="15">after<\/p>/);
});

test('a document\'s title block, abstract and contents, as \\maketitle, @abstract and \\tableofcontents set them', () => {
  const doc = [
    '---', // 0
    'documentclass: article', // 1
    "title: 'Notes\\\\on Things'", // 2
    'subtitle: On *things*', // 3
    'author: [Someone, Someone Else]', // 4
    'institute: [A University, Another]', // 5
    'date: 3 December 2026', // 6
    'toc: true', // 7
    '---', // 8
    '', // 9
    '# Introduction', // 10
    '', // 11
    '@abstract', // 12
    'An *abstract*, in the body.', // 13
    '', // 14
    '```', // 15
    '@end abstract', // 16
    '```', // 17
    '% a comment', // 18
    '@end abstract', // 19
    '', // 20
    '## Details {.unnumbered}', // 21
    '## More', // 22
    '@abstract', // 23
    'a second one', // 24
    '@end', // 25
  ].join('\n');
  const html = renderDeck(doc);
  assert.match(html, /<div class="jb-maketitle" data-line="0"><div class="jb-title">Notes<br>on Things<\/div><div class="jb-subtitle">On <em>things<\/em><\/div><div class="jb-author"><span>Someone<\/span><span>Someone Else<\/span><\/div><div class="jb-institute"><span>A University<\/span><span>Another<\/span><\/div><div class="jb-date">3 December 2026<\/div><\/div>/);
  // the abstract, lifted out to under the title from wherever it stands; a fence in it holds
  assert.match(html, /<\/div>\n<div class="jb-abstract" data-line="12"><div class="jb-abstract-title">Abstract<\/div><p data-line="13">An <em>abstract<\/em>, in the body.<\/p>\n<pre[^>]*><code>@end abstract\n<\/code><\/pre><\/div>\n<div class="jb-doctoc">/);
  assert.doesNotMatch(html, /a comment|a second one/);
  // one abstract: a second is left out, and said so
  assert.match(html, /<div class="jb-error jb-errorblock" data-line="23">a document has one &#39;@abstract&#39;|<div class="jb-error jb-errorblock" data-line="23">a document has one '@abstract'/);
  // the contents: numbered headings, linking to them
  assert.match(html, /<div class="jb-doctoc"><div class="jb-doctoc-title">Contents<\/div><ul><li class="jb-toc-section"><a href="#user-content-jb-sec-1"><span class="jb-secnum">1<\/span>Introduction<\/a><\/li><li class="jb-toc-subsection"><a href="#user-content-jb-sec-3"><span class="jb-secnum">1.1<\/span>More<\/a><\/li><\/ul><\/div>/);
  // book has no abstract environment: a quotation stands in; no title: no title block
  assert.match(renderDeck('---\ndocumentclass: book\n---\n@abstract\nx\n@end\n# A\n'), /<div class="jb-abstract jb-abstract-quote" data-line="3"><div class="jb-abstract-title">Abstract\.<\/div>/);
  assert.doesNotMatch(renderDeck('---\ndocumentclass: article\n---\n# A\n'), /jb-maketitle|jb-doctoc/);
  assert.doesNotMatch(renderDeck('---\ndocumentclass: article\ntitle: T\ntitlepage: false\n---\n# A\n'), /jb-maketitle/);
  // abstract: in the metadata is not read, and said so; in a deck @abstract is a directive
  assert.match(renderDeck('---\ndocumentclass: article\nabstract: x\n---\n# A\n'), /jb-errorblock" data-line="0">&#39;abstract:&#39;|jb-errorblock" data-line="0">'abstract:' in the metadata is not read/);
  assert.match(renderDeck('# A\n@abstract\nx\n@end\n'), /<div class="jb-env" data-line="1"><span class="jb-tag">abstract<\/span><p data-line="2">x<\/p><\/div>/);
  // an unclosed abstract ends at a heading
  const unclosed = renderDeck('---\ndocumentclass: article\n---\n@abstract\nshort\n# A\nbody\n');
  assert.match(unclosed, /jb-abstract" data-line="3">.*short.*<\/div>\n<h2 class="jb-h jb-section" data-line="5"/s);
  // babel's words, by lang
  const cs = renderDeck('---\ndocumentclass: book\nlang: cs\ntoc: true\n---\n@abstract\nx\n@end\n# A\n![Graf](g.png)\n');
  assert.match(cs, /lang="cs"/);
  assert.match(cs, /Abstrakt\./);
  assert.match(cs, /Obsah/);
  assert.match(cs, /<span class="jb-chaptername">Kapitola 1<\/span>/);
  assert.match(cs, /Obrázek 1:/);
});

test('a document\'s body: one footnote per document, at the end; theorems and figures numbered; a pause an error', () => {
  const doc = [
    '---', 'documentclass: article', '---', // 0-2
    '# A', // 3
    '', // 4
    'x[^n] and [above](#a)', // 5
    '', // 6
    '@theorem Soundness', // 7
    'Every path is feasible[^m].', // 8
    '@end', // 9
    '@lemma', // 10
    'L.', // 11
    '@end', // 12
    '@proof', // 13
    'P.', // 14
    '@end', // 15
    '', // 16
    '\\pausex', // 17
    '', // 18
    '![A figure](f.png){width=0.3}', // 19
    '', // 20
    '# B {#a}', // 21
    '', // 22
    'y[^n] \\pause z', // 23
    '', // 24
    '@columns', // 25
    '@column 0.5', // 26
    'left', // 27
    '@column 0.5', // 28
    'right', // 29
    '@end columns', // 30
    '', // 31
    '![Another](g.png)', // 32
    '', // 33
    '[^n]: Note.', // 34
    '[^m]: Other.', // 35
  ].join('\n');
  const html = renderDeck(doc);
  assert.match(html, /x<sup class="jb-fnref"><a href="#user-content-jbfn-1">1<\/a><\/sup> and <a href="#a">above<\/a>/);
  assert.match(html, /y<sup class="jb-fnref"><a href="#user-content-jbfn-1">1<\/a><\/sup> <span class="jb-error jb-slideonly"[^>]*>\\pause<\/span> z/, 'a later reference is the first one\'s mark');
  assert.match(html, /<section class="jb-footnotes"><div class="jb-fn" id="user-content-jbfn-1"><sup class="jb-fnmark">1<\/sup> Note.<\/div><div class="jb-fn" id="user-content-jbfn-2"><sup class="jb-fnmark">2<\/sup> Other.<\/div><\/section>\n<\/div><\/div>$/);
  assert.match(html, /<div class="jb-blocktitle">Theorem 1 \(Soundness\)<\/div>/);
  assert.match(html, /<div class="jb-blocktitle">Lemma 2<\/div>/);
  assert.match(html, /<div class="jb-blocktitle">Proof\.<\/div>/);
  assert.match(html, /<figcaption><span class="jb-figlabel">Figure 1:<\/span> A figure<\/figcaption>/);
  assert.match(html, /<figcaption><span class="jb-figlabel">Figure 2:<\/span> Another<\/figcaption>/);
  // jimbeamer 0.6: an article, and a pause is for slides (0.5's beamerarticle made it nothing)
  assert.match(html, /<div data-line="17" class="jb-latexline"><span class="jb-error jb-slideonly" title="'\\pausex' is for slides, and a document has none[^"]*">\\pausex<\/span><\/div>/);
  assert.match(html, /^<div class="jb-doc"><div class="jb-paper">\n<div class="jb-error jb-errorblock jb-refused" data-line="0">jimbeamer writes nothing for this document: a document cannot hold what only a slide means \('\\pausex', '\\pause'\)\. Remove it, or keep it inside an @if\.<\/div>/);
  assert.doesNotMatch(html, /jb-pause/);
  assert.match(html, /<div class="jb-columns jb-paracol" data-line="25"><div class="jb-column" data-jb-width="50%" data-line="26">/);
  assert.match(html, /<h2 class="jb-h jb-section" data-line="21" id="user-content-a"><span class="jb-secnum">2<\/span>B<\/h2>/);
  // a footnote in a heading is left out, and not in the contents at all
  const t = renderDeck('---\ndocumentclass: article\ntoc: true\n---\n# A[^n]\nx[^n]\n\n[^n]: N.\n');
  assert.match(t, /<li class="jb-toc-section"><a href="#user-content-jb-sec-1"><span class="jb-secnum">1<\/span>A<\/a><\/li>/);
  assert.match(t, /A<span class="jb-error jb-leftout"[^>]*>\[\^n\]<\/span><\/h2>/);
  assert.match(t, /x<sup class="jb-fnref"><a href="#user-content-jbfn-1">1<\/a><\/sup>/);
});

test('a \'===\' slide block in a document is an error, shown where it stands; the rest is still drawn', () => {
  for (const [block, named] of [['title: Why **it** grows\nlabel: g\n', " titled 'Why **it** grows'"], ['label: g\n', " labelled 'g'"], ['ifnot: notes\n', '']]) {
    const html = renderDeck(`---\ndocumentclass: article\n---\n# A\n\n===\n${block}---\n\nafter\n`);
    assert.match(html, new RegExp(`<div class="jb-error jb-errorblock" data-line="5">a (?:'|&#39;)===(?:'|&#39;) slide block${named.replace(/[*]/g, '\\*').replace(/'/g, "(?:'|&#39;)")} in a document: a document has no slides, and jimbeamer stops here and writes nothing\\. Write a heading instead\\.</div>`));
    assert.match(html, /<p data-line="\d+">after<\/p>/);
  }
  // a block that names no key of a slide's is no block (a rule, and text)
  assert.doesNotMatch(renderDeck('---\ndocumentclass: article\n---\n===\nfoo: bar\n---\n'), /jb-errorblock/);
});

test('a document: every heading and top-level block carries its source line; lengths follow geometry', () => {
  const doc = ['---', 'documentclass: article', 'title: T', '---', '', '# One', '', '* a', '* b', '', '@block x', 'in', '@end', '', '```', 'code', '```', '', '## Two', '', '1. x', '2. y', '', '- [ ] task'];
  const html = renderDeck(doc.join('\n'));
  const lines = [...html.matchAll(/data-line="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual([...new Set(lines)], [0, 5, 7, 8, 10, 11, 14, 18, 20, 21, 23]);
  for (const l of lines) assert.ok(l === 0 || doc[l].trim(), `line ${l} is blank`);
  // lengths are of the text's width: LaTeX's for the class and type size, or what `geometry` leaves
  const width = (meta) => +renderDeck(`---\ndocumentclass: article\n${meta}\n---\n![x](f.png){width=30mm}`).match(/data-jb-width="([\d.]+)cqw"/)[1];
  assert.equal(width(''), 24.74); // 30 mm of a 121 mm text
  assert.ok(Math.abs(width('fontsize: 12pt') - 3000 / (390 * 0.3515)) < 0.01);
  assert.ok(Math.abs(width('geometry: [a4paper, margin=2cm]') - 3000 / 170) < 0.01);
});

test('a percentage width or height on an image: a fraction of the text, and still a figure', () => {
  // as pandoc reads it, and jimbeamer since 0.6 (its #48; 0.5 handed `width=20%` to
  // \includegraphics as written, where the % commented out the rest): 0.2\textwidth
  const fig = (attrs, doc = true) => {
    const html = renderDeck(`${doc ? '---\ndocumentclass: article\n---\n' : '# S\n\n'}![A captioned figure](f.svg){${attrs}}\n`);
    const m = html.match(/<figure class="jb-figure" data-line="\d+"><img src="f.svg" alt="A captioned figure"([^>]*)><figcaption><span class="jb-figlabel">Figure(?: 1)?:<\/span> A captioned figure<\/figcaption><\/figure>/);
    assert.ok(m, `no figure for {${attrs}}: ${html}`);
    return m[1];
  };
  for (const doc of [true, false]) {
    assert.equal(fig('width=20%', doc), ' data-jb-width="20%"');
    assert.equal(fig('width=20%', doc), fig('width=0.2', doc));
    assert.equal(fig('width=12.5%', doc), ' data-jb-width="12.5%"');
    assert.equal(fig('height=50%', doc), fig('height=0.5', doc));
    assert.equal(fig('width=0.5\\textwidth', doc), ' data-jb-width="50%"');
    assert.equal(fig('.plain #fig width=50% height=3cm', doc), fig('width=0.5 height=3cm', doc));
    assert.match(fig('width=3cm', doc), /^ data-jb-width="\d+(\.\d+)?cqw"$/);
    // what is not a length is left out, but the figure and its caption stay (as jimbeamer's do)
    for (const bad of ['width=abc', 'width=20%%', 'width=%', 'clip', 'width= ', '.plain']) assert.equal(fig(bad, doc), '', bad);
    assert.equal(fig('width=abc height=0.5', doc), fig('height=0.5', doc));
  }
  assert.equal(fig('width=3cm'), ' data-jb-width="24.74cqw"'); // 30 mm of a 121 mm text
  // without alt text, a bare image, sized all the same; inline, in its sentence
  assert.match(renderDeck('# S\n\n![](f.svg){width=20%}\n'), /<p data-line="2"><img src="f.svg" alt="" data-jb-width="20%"><\/p>/);
  assert.match(renderDeck('# S\n\nSee ![x](f.svg){width=abc} here\n'), /<p data-line="2">See <img src="f.svg" alt="x"> here<\/p>/);
});

test('the outline (Ctrl+P, #): headings as jimbeamer reads them, without their attributes', () => {
  const doc = '---\ndocumentclass: article\n---\n# Introduction {#intro}\n\n## Details[^n] {.unnumbered}\n\n```\n# not one\n```\n<!--\n# parked\n-->\n===\ntitle: A slide\n---\n\nText\n----\n\n# Appendix {.part}\n';
  assert.deepEqual(jimbeamerOutline(doc), [
    { text: 'Introduction', level: 1, line: 3, slug: 'intro' },
    { text: 'Details', level: 2, line: 5, slug: '' },
    { text: 'Text', level: 2, line: 17, slug: '' },
    { text: 'Appendix', level: 1, line: 20, slug: '' },
  ]);
  const deck = '---\ntitle: T\n---\n# Part {.section}\n# First {#f .fragile}\nx\n\n===\ntitle: Second\n---\n\ny\n\n---\n\nuntitled\n# Sub {.subsection}\n# Third\n';
  assert.deepEqual(jimbeamerOutline(deck), [
    { text: 'Part', level: 1, line: 3, slug: '' },
    { text: 'First', level: 2, line: 4, slug: 'f' },
    { text: 'Second', level: 2, line: 7, slug: '' },
    { text: 'Sub', level: 2, line: 16, slug: '' },
    { text: 'Third', level: 3, line: 17, slug: '' },
  ]);
});

test('a title or date shaped like a list item is still text: 3. prosince 2026', () => {
  assert.match(renderDeck('---\ntitle: T\ndate: 3. prosince 2026\n---\n# a'), /<div class="jb-date">3\. prosince 2026<\/div>/);
  assert.match(renderDeck('# 1) First'), /<div class="jb-frametitle">1\) First<\/div>/);
  assert.match(renderDeck('# - dash'), /<div class="jb-frametitle">- dash<\/div>/);
});

// ---- safety

const TAGS = new Set(('a b blockquote br code dd del div dl dt em figcaption figure h1 h2 h3 h4 h5 h6 hr i img input '
  + 'li ol p pre section span strong sub sup table tbody td th thead tr u ul abbr bdi bdo caption cite col colgroup dfn '
  + 'ins kbd mark picture q rp rt ruby s samp small source strike summary details tfoot tt var wbr svg path').split(' '));
const ATTRS = new Set(('abbr align alt border cite class colspan datetime dir height href hreflang id lang media '
  + 'name open rowspan scope span src srcset start summary title type valign width checked disabled reversed '
  + 'viewbox d fill aria-hidden aria-label role data-line data-path rel target data-jb-width data-jb-height data-jb-ratio data-jb-mode data-jb-ov').split(' '));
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
      // (an overlay's mode, and its specification: digits, + . - , | ( ) @ : and letters)
      if (name === 'data-jb-mode') { if (!/^(only|uncover|invisible|action|alt|temporal|pause|switch)$/.test(value)) out.push(`${name}="${value}"`); }
      else if (name === 'data-jb-ov') { if (!/^[-+\d.,|()@ a-z:]+$/.test(value)) out.push(`${name}="${value}"`); }
      else if (name.startsWith('data-jb-') && !/^\d+(\.\d+)?(%|cqw|em)$|^\d+\.\d+$/.test(value)) out.push(`${name}="${value}"`);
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
  (v) => `# F\nx[^a] =+=${v.replace(/\n/g, ' ')}== ===${v.replace(/\n/g, ' ')}==\n\n[^a]: ${v.replace(/\n/g, ' ')}\n\n    ${v.replace(/\n/g, ' ')}`,
  (v) => `# F\n[^${v.replace(/[\s\]]/g, '')}] @note ${v.replace(/\n/g, ' ')}\n@note ${v.replace(/\n/g, ' ')}\nx\n@end`,
  (v) => `---\ndocumentclass: article\ntitle: '${v.replace(/'/g, "''").replace(/\n/g, ' ')}'\ninstitute: x\nlang: ${v.replace(/\s/g, '')}\ntoc: true\n---\n@abstract\n${v}\n@end\n# ${v.replace(/\n/g, ' ')} {#${v.replace(/[^\w-]/g, '')}}\n${v}[^a]\n\n===\ntitle: ${v.replace(/\n/g, ' ')}\n---\n\n[^a]: ${v.replace(/\n/g, ' ')}`,
  (v) => `---\ndocumentclass: book\ngeometry: margin=${v.replace(/\s/g, '')}\n---\n# a\n![${v.replace(/\n/g, ' ')}](x.png){width=${v.replace(/\s/g, '')}}\n@theorem ${v.replace(/\n/g, ' ')}\nx\n@end`,
  // a macro's body, and its argument: from the metadata, a @preamble, the body, maths
  (v) => `---\nheader-includes: |\n  \\newcommand{\\x}{${v.replace(/\n/g, ' ')}}\n---\n@preamble\n\\newcommand{\\y}[2][${v.replace(/[\n\]]/g, ' ')}]{#1 #2 \\href{#2}{#1}}\n@end\n`
    + `# F\n\\x \\y{${v}} \\y[${v.replace(/[\n\]]/g, ' ')}]{x} [${v.replace(/\n/g, ' ')}]{.y} $\\x$\n\\newcommand{\\z}[1]{\\textbf{#1}${v.replace(/\n/g, ' ')}}\n\\z{${v}} \\z \\z{\\z}`,
];

test('neutralised: every XSS vector in every place a deck takes text', () => {
  const failures = [];
  for (const v of VECTORS) {
    for (let p = 0; p < PLACES.length; p++) {
      // (the maths texmath.js writes is checked on its own: raw MathML is not allowed)
      const { rest, wrong } = withoutOwnMath(renderDeck(PLACES[p](v)));
      const bad = [...problems(rest), ...wrong];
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
  const deck = (n) => Array.from({ length: n }, (_, k) => frame(k)).join('\n');
  assert.equal(slides(renderDeck(deck(1500))).length, 1500);
  assertLinear('a long deck', (n) => { const s = deck(n); return [() => renderDeck(s), s]; }, { n: 500, fast: 100 });
  const inputs = (n) => [
    '==a '.repeat(n), '$a '.repeat(n), '[a]'.repeat(n), '[a'.repeat(n), '\\foo{'.repeat(n), '{'.repeat(n), '`a '.repeat(n),
    '~~a '.repeat(n), '"'.repeat(n), '-- '.repeat(n), '\\('.repeat(n), '@x\n'.repeat(n / 10), '\\begin{x}\n'.repeat(n / 10),
    '(a) x\n'.repeat(n / 10), '![a](b){'.repeat(n / 10), '\\textbf{\\emph{'.repeat(n / 10), '$\\frac{'.repeat(n / 10) + '$',
    '=+=a '.repeat(n), '===a '.repeat(n), '[^a] '.repeat(n), '[^a]: x\n'.repeat(n / 10), '<!-- a\n'.repeat(n / 10),
  ];
  inputs(10).forEach((evil, i) => {
    assertLinear(`${JSON.stringify(evil.slice(0, 12))}…`, (n) => {
      const [deck, document] = [`# F\n${inputs(n)[i]}`, `---\ndocumentclass: article\n---\n# F\n${inputs(n)[i]}\n[^a]: x`];
      return () => { renderDeck(deck); renderDeck(document); };
    }, { n: 6000 });
  });
  // a long document
  const doc = (n) => `---\ndocumentclass: article\ntoc: true\n---\n${Array.from({ length: n }, (_, k) => frame(k).replace(/^# /, k % 3 ? '## ' : '# ')).join('\n')}`;
  assert.equal((renderDeck(doc(1500)).match(/class="jb-h /g) || []).length, 1500);
  assertLinear('a long document', (n) => { const s = doc(n); return [() => renderDeck(s), s]; }, { n: 500, fast: 100 });
});

test('maths: relations side by side (::=, :=, <=) are one operator, as typed, spaced as a relation', () => {
  const html = renderDeck(['# G', '$e ::= x \\mid y$, $a := b$, $a =: b$, $p <= q$, $f: A$, $x+y=z$, $a \\coloneqq b$'].join('\n'));
  const rel = (op) => `<mo lspace="0.2778em" rspace="0.2778em">${op}</mo>`;
  assert.ok(html.includes(`<mi class="jb-v" mathvariant="normal">e</mi>${rel('::=')}<mi class="jb-v" mathvariant="normal">x</mi>`));
  assert.ok(html.includes(`<mi class="jb-v" mathvariant="normal">a</mi>${rel(':=')}<mi class="jb-v" mathvariant="normal">b</mi>`));
  assert.ok(html.includes(rel('=:')));
  assert.ok(html.includes(rel('&lt;=')));
  // a colon alone is a relation too, as in TeX ($f\colon A$ is the punctuation)
  assert.ok(html.includes(`<mi class="jb-v" mathvariant="normal">f</mi>${rel(':')}<mi class="jb-v" mathvariant="normal">A</mi>`));
  assert.ok(html.includes('<mi class="jb-v" mathvariant="normal">x</mi><mo lspace="0.2222em" rspace="0.2222em">+</mo><mi class="jb-v" mathvariant="normal">y</mi><mo lspace="0.2778em" rspace="0.2778em">=</mo><mi class="jb-v" mathvariant="normal">z</mi>'));
  assert.ok(html.includes(`<mi class="jb-v" mathvariant="normal">a</mi>${rel('≔')}<mi class="jb-v" mathvariant="normal">b</mi>`)); // spelt out, it is the one glyph
  assert.equal(html.match(/≔/g).length, 1);
});

test('maths environments as directives (@equation … @end equation) are display maths, numbered as LaTeX numbers them', () => {
  const doc = (body) => renderDeck(`---\ndocumentclass: article\n---\n${body}`);
  const html = doc('@equation\n\\int_x^y v(x) dt\n@end equation\n\n@align\na &= b \\\\\n&= c\n@end align\n\n\\begin{equation}\nE = mc^2\n\\end{equation}\n\n@equation\nx \\nonumber\n@end equation\n');
  const displays = html.match(/<div[^>]*class="jb-math jb-math-display[^>]*>/g);
  assert.equal(displays.length, 4);
  assert.match(displays[0], /jb-numbered" data-line="3"/);
  assert.doesNotMatch(html, /jb-tag">equation|<code class="jb-tex"[^>]*>\\int/);
  assert.match(html, /<msubsup>|<munderover>/);
  assert.match(html, /<mtable/);
  // (the align's rows are 2 and 3)
  assert.deepEqual([...html.matchAll(/jb-eqno">\((\d+)\)/g)].map((m) => m[1]), ['1', '4']);
  // a deck numbers them too, across slides
  const deck = renderDeck('# A\n\n@equation\nx\n@end equation\n\n# B\n\n@equation\ny\n@end equation\n');
  assert.deepEqual([...deck.matchAll(/jb-eqno">\((\d+)\)/g)].map((m) => m[1]), ['1', '2']);
  // the TeX is escaped, in the tooltip and the annotation
  assert.doesNotMatch(doc('@equation\na < b & "c"\n@end equation\n'), /a < b|& "c"/);
});

test('align and its kin are numbered a row, as amsmath numbers them; their starred forms not at all', () => {
  const nums = (html) => [...html.matchAll(/<mtd columnalign="right" class="tex-eqpad tex-eqno">(?:<mtext>([^<]*)<\/mtext>)?<\/mtd>/g)].map((m) => m[1] ?? '');
  const doc = (body) => renderDeck(`---\ndocumentclass: article\n---\n${body}`);
  // a number a row, on the document's one counter (shared with @equation); \nonumber and
  // \notag none; \tag{x} its own, (x), and \tag*{x} x
  const html = doc('@equation\nE\n@end\n\n@align\na &= b \\\\\nc &= d \\nonumber \\\\\ne &= f \\tag{T} \\\\\ng &= h \\notag \\\\\ni &= j \\tag*{S}\\\\\nk &= l\n@end\n\n@equation\nF\n@end\n');
  assert.deepEqual(nums(html), ['(2)', '', '(T)', '', 'S', '(3)']);
  assert.deepEqual([...html.matchAll(/jb-eqno">\((\d+)\)/g)].map((m) => m[1]), ['1', '4']);
  assert.match(html, /class="jb-math jb-math-display jb-numbered-rows" data-line="\d+"/);
  // (the tag is the number, not in the formula)
  assert.equal(html.replace(/<annotation[^]*?<\/annotation>|title="[^"]*"/g, '').match(/\(T\)/g).length, 1);
  // every row as wide, so that the numbers are a column, whatever each row holds
  const ragged = doc('@align\na &= b & c &= d \\\\\ne &= f\n@end\n');
  for (const row of ragged.match(/<mtr>[^]*?<\/mtr>/g)) assert.equal(row.match(/<mtd/g).length, 6);
  // gather, flalign, alignat and eqnarray too, and the raw environments, in a deck as well
  for (const env of ['gather', 'flalign', 'eqnarray']) assert.deepEqual(nums(doc(`@${env}\na \\\\\nb\n@end\n`)), ['(1)', '(2)'], env);
  assert.deepEqual(nums(doc('@alignat{2}\na &= b \\\\\nc &= d\n@end\n')), ['(1)', '(2)']);
  assert.deepEqual(nums(renderDeck('# F\n\n\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}\n\n\\begin{gather}\nx \\\\\ny\n\\end{gather}\n')), ['(1)', '(2)', '(3)', '(4)']);
  // multline: one number, on its last row
  assert.deepEqual(nums(doc('@multline\na \\\\\nb \\\\\nc\n@end\n')), ['', '', '(1)']);
  // a row break inside braces or an inner environment is not the display's
  assert.deepEqual(nums(doc('@align\na &= \\begin{matrix} 1 \\\\ 2 \\end{matrix} \\\\\nb &= {x \\\\ y}\n@end\n')), ['(1)', '(2)']);
  // and the numbers are the display's, not the inner environment's (#107)
  for (const inner of ['pmatrix', 'cases', 'aligned', 'matrix']) {
    const h = renderDeck(`# F\n\n\\begin{align}\nA &= \\begin{${inner}} 1 \\\\ 2 \\end{${inner}} \\\\\nb &= c\n\\end{align}\n`);
    assert.deepEqual(h.match(/<mtable class="[^"]*"/g).map((m) => m.includes('tex-numbered')), [true, false], inner);
    assert.deepEqual(nums(h), ['(1)', '(2)'], inner);
  }
  // a trailing \\ makes no row, and \\[2pt] and \\* are row breaks
  assert.deepEqual(nums(doc('@align\na \\\\[2pt]\nb \\\\*\nc \\\\\n@end\n')), ['(1)', '(2)', '(3)']);
  // starred: none, and nothing counted
  for (const env of ['align*', 'gather*', 'flalign*', 'multline*', 'alignat*']) {
    const h = renderDeck(`# F\n\n\\begin{${env}}${env.startsWith('alignat') ? '{1}' : ''}\na \\\\\nb\n\\end{${env}}\n\n\\begin{equation}\nx\n\\end{equation}\n`);
    assert.deepEqual(nums(h), [], env);
    assert.doesNotMatch(h, /tex-numbered/);
    assert.match(h, /jb-eqno">\(1\)/);
  }
});

test('@align* is align*, unnumbered, marked: jimbeamer writes \\begin{align}{*}', () => {
  for (const name of ['align', 'gather', 'equation']) {
    const html = renderDeck(`---\ndocumentclass: article\n---\n@${name}*\na \\\\\nb\n@end\n\n@equation\nx\n@end\n`);
    assert.doesNotMatch(html, /tex-numbered|jb-numbered-rows/, name);
    assert.match(html, new RegExp(`class="jb-math jb-math-display jb-error" data-line="3" title="jimbeamer reads the \\* as an argument and writes \\\\begin\\{${name}\\}\\{\\*\\}`));
    assert.match(html, new RegExp(`\\\\begin\\{${name}\\*\\}`));
    // (no stray star in the formula, and the next number is still 1)
    assert.doesNotMatch(html.replace(/<annotation[^]*?<\/annotation>|title="[^"]*"/g, ''), /\*/);
    assert.match(html, /jb-eqno">\(1\)/);
  }
  // a deck too; and an argument that is not the star is not marked
  assert.match(renderDeck('# F\n\n@align*\na\n@end\n'), /jb-math-display jb-error"/);
  assert.doesNotMatch(renderDeck('# F\n\n@alignat{2}\na\n@end\n'), /jb-error/);
});

// ---- jimbeamer 0.6: a document is an article (paracol's columns, amsthm's theorems, @note a
// box, what only a slide means an error), pipe tables, a column's width in percent. The cases
// are those of jimbeamer's tests/test_jimbeamer.py.

const article = (body, meta = '') => renderDeck(`---\ndocumentclass: article\n${meta}---\n\n# A\n\n${body}`);
/** What the document's summary says jimbeamer refuses ([] when it refuses nothing). */
const refused = (html) => {
  const m = html.match(/<div class="jb-error jb-errorblock jb-refused" data-line="0">jimbeamer writes nothing for this document: a document cannot hold what only a slide means \(([^)]*)\)\. Remove it, or keep it inside an @if\.<\/div>/);
  return m ? [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')) : [];
};

test('a column\'s width: a fraction of the line, as a number or a percentage; a length as it is', () => {
  const widths = (head, deck = true) => [...renderDeck(`${deck ? '' : '---\ndocumentclass: article\n---\n'}# S\n\n@block T\n@columns\n${head}\nx\n@column 0.5\ny\n@end columns\n@end block\n`)
    .matchAll(/<div class="jb-column"(?: data-jb-width="([^"]*)")?/g)].map((m) => m[1] ?? '');
  // (on a slide, the text's width, 108 mm of 4:3's 128, as the slide's: cqw)
  for (const deck of [true, false]) {
    const w = (pct) => (deck ? `${Math.round(pct * 108 / 128 * 100) / 100}cqw` : `${pct}%`);
    assert.deepEqual(widths('@column 0.4', deck), [w(40), w(50)]);
    assert.deepEqual(widths('@column 40%', deck), [w(40), w(50)]);
    assert.deepEqual(widths('@column 33.3%', deck), [w(33.3), w(50)]);
    assert.deepEqual(widths('@column .5%', deck), [w(0.5), w(50)]);
    assert.deepEqual(widths('@column {0.4\\textwidth}', deck), [w(40), w(50)]);
    assert.match(widths('@column 4cm', deck)[0], /^\d+(\.\d+)?cqw$/);
    // written as LaTeX, `{40%}` is a comment to LaTeX, and no width here
    assert.deepEqual(widths('@column {40%}', deck), ['', w(50)]);
    assert.deepEqual(widths('@column 20 %', deck), ['', w(50)]);
  }
  assert.match(renderDeck('# S\n\n@minipage 30%\nx\n@end\n'), /<div class="jb-column" data-jb-width="25.31cqw" data-line="2">/);
  // Madrid's text is 1 em from the edges (10.95 pt at 11 pt), not 1 cm: more of the slide
  const madrid = [...renderDeck('---\ntheme: Madrid\n---\n# S\n\n@columns\n@column 0.5\nx\n@column 0.5\ny\n@end columns\n')
    .matchAll(/data-jb-width="([\d.]+)cqw"/g)].map((m) => +m[1]);
  const half = Math.round(50 * (128 - 2 * 10.95 * 0.3515) / 128 * 100) / 100;
  assert.deepEqual(madrid, [half, half]);
});

test('beamer\'s look: the theme on the deck; a separator slide plain and unnumbered; the headline and footline a theme draws', () => {
  const deck = (theme) => renderDeck(`---\ntitle: T\nauthor: A\ninstitute: I\n${theme ? `theme: ${theme}\n` : ''}---\n# One {.section}\n# F\nx\n# Two {.section}\n# G\ny\n`);
  assert.match(deck(''), /<div class="jb-deck jb-ar-43 jb-fs-11 jb-theme-default jb-inner-default jb-outer-default"/);
  assert.match(deck('Madrid'), /<div class="jb-deck jb-ar-43 jb-fs-11 jb-theme-madrid jb-inner-rounded jb-outer-infolines [^"]*jb-bar/);
  // the separator slides: no number, headline or footline (\frame[plain,noframenumbering])
  const s = slides(deck('Madrid'));
  assert.deepEqual(s.map((x) => x.cls), ['jb-frame jb-titlepage', 'jb-frame jb-sectionpage jb-plain', 'jb-frame', 'jb-frame jb-sectionpage jb-plain', 'jb-frame']);
  assert.doesNotMatch(s[1].body, /jb-footline|jb-headline/);
  assert.deepEqual(s.map((x) => (x.body.match(/class="jb-num">([^<]*)</) || [])[1] ?? '-'), ['1 / 3', '-', '2 / 3', '-', '3 / 3']);
  assert.match(s[2].body, /<div class="jb-footline jb-infolines"><span>A<span class="jb-inst">\(I\)<\/span><\/span><span>T<\/span>/);
  // Warsaw: every section above, the current one marked; author | title below
  const w = slides(deck('Warsaw'));
  assert.match(w[4].body, /^<div class="jb-headline"><span><span>One<\/span><span class="jb-current">Two<\/span><\/span><span><\/span><\/div><div class="jb-frametitle">G<\/div>/);
  assert.match(w[4].body, /<div class="jb-footline jb-split"><span>A<\/span><span>T<\/span><\/div>$/);
  assert.doesNotMatch(slides(deck(''))[2].body, /jb-headline/);
  // Berlin (miniframes) and Frankfurt (smoothbars): every section over a ring a frame (its
  // section page's too), the current frame's filled; Berlin's a bar for the subsection below,
  // and author, institute | title in the footline, without a number
  const b = slides(deck('Berlin'));
  assert.match(b[0].body, /^<div class="jb-headline jb-navigation"><div class="jb-nav"><span><span>One<\/span><span class="jb-dots"><i><\/i><i><\/i><\/span><\/span><span><span>Two<\/span><span class="jb-dots"><i><\/i><i><\/i><\/span><\/span><\/div><div class="jb-subbar"><\/div><\/div>/);
  assert.match(b[4].body, /<span class="jb-current"><span>Two<\/span><span class="jb-dots"><i><\/i><i class="jb-on"><\/i><\/span><\/span>/);
  assert.match(b[4].body, /<div class="jb-footline jb-miniframes"><span><span>A<\/span><span>I<\/span><\/span><span><span>T<\/span><\/span><\/div>$/);
  assert.doesNotMatch(slides(deck('Frankfurt'))[2].body, /jb-subbar|jb-footline jb-/);
  assert.match(slides(deck('Frankfurt'))[2].body, /<span class="jb-current"><span>One<\/span><span class="jb-dots"><i><\/i><i class="jb-on"><\/i><\/span>/);
  // AnnArbor and CambridgeUS (infolines, unlike Madrid): the current section | subsection above
  assert.match(slides(deck('AnnArbor'))[4].body, /^<div class="jb-headline jb-infolines"><span>Two<\/span><span><\/span><\/div><div class="jb-frametitle">G/);
  assert.doesNotMatch(slides(deck('Madrid'))[4].body, /jb-headline/);
  // a formula's single letters marked, for the sans serif beamer sets them in; not in a document
  assert.match(renderDeck('# F\n$x + \\sin y$'), /<mi class="jb-v" mathvariant="normal">x<\/mi>.*<mi>sin<\/mi>.*<mi class="jb-v" mathvariant="normal">y<\/mi>/);
  assert.doesNotMatch(renderDeck('---\ndocumentclass: article\n---\n$x$'), /jb-v/);
});

test('beamer\'s themes, colour themes and font themes, as the classes app.css draws them by', () => {
  const look = (meta) => themeLook(parseMeta(meta.split('\n'))).cls.split(' ');
  // a theme: its inner and outer theme, its colour themes part by part, and what has a background
  assert.deepEqual(look('theme: Madrid'), ['jb-theme-madrid', 'jb-inner-rounded', 'jb-outer-infolines', 'jb-cpal-whale', 'jb-ctl-whale', 'jb-cblk-orchid', 'jb-bar', 'jb-tlbox', 'jb-blkbox', 'jb-shadow']);
  assert.deepEqual(look(''), ['jb-theme-default', 'jb-inner-default', 'jb-outer-default']);
  // a colour theme after the theme's: the later wins, part by part (Boadilla is rose, then dolphin)
  assert.deepEqual(look('theme: Boadilla').filter((c) => c.startsWith('jb-c')), ['jb-cblk-rose', 'jb-cpal-dolphin', 'jb-ctl-dolphin']);
  assert.deepEqual(look('theme: Madrid\ncolortheme: beaver').filter((c) => c.startsWith('jb-c')),
    ['jb-cpal-beaver', 'jb-ctl-beaver', 'jb-cblk-orchid', 'jb-cft-beaver', 'jb-cal-beaver']);
  // one the theme loaded already loads nothing; one beamer does not have is not read
  assert.deepEqual(look('theme: Warsaw\ncolortheme: orchid'), look('theme: Warsaw'));
  assert.deepEqual(look('colortheme: nosuch'), look(''));
  // whether titles and blocks have a background is the colour themes'
  assert.ok(look('colortheme: whale').includes('jb-bar') && look('colortheme: whale').includes('jb-tlbox'));
  assert.ok(!look('colortheme: dolphin').includes('jb-bar'));
  assert.ok(look('colortheme: orchid').includes('jb-blkbox') && !look('colortheme: lily').includes('jb-blkbox'));
  assert.ok(look('colortheme: albatross').includes('jb-ctxt-albatross'));
  // a rounded theme with a shadow boxes its blocks whatever their colours; Copenhagen has none
  assert.ok(look('theme: AnnArbor').includes('jb-blkbox') && look('theme: AnnArbor').includes('jb-shadow'));
  assert.ok(!look('theme: Copenhagen').includes('jb-shadow'));
  // the themes that set block titles at the text's size
  assert.ok(look('theme: Frankfurt').includes('jb-btnormal') && !look('theme: Madrid').includes('jb-btnormal'));
  // a theme beamer does not have: the default one, its name kept
  assert.deepEqual(look('theme: Nosuch'), ['jb-theme-nosuch', 'jb-inner-default', 'jb-outer-default']);
  // font themes
  assert.ok(look('fonttheme: serif').includes('jb-font-serif'));
  assert.ok(look('fonttheme: structurebold').includes('jb-font-structurebold'));
  assert.ok(!look('fonttheme: default').some((c) => c.startsWith('jb-font')));
  // minted's colours
  assert.match(renderDeck('---\nhighlighter: minted\n---\n# a'), /class="jb-deck [^"]* jb-minted"/);
});

test('a tabular as its column spec and rules say; a proof titled as beamer titles it; maths environments in one paragraph', () => {
  const tab = (src) => renderDeck(`# F\n\n${src}\n`).match(/<table[^]*<\/table>/)[0];
  // alignment and rules from the spec: | before a column (the first) or after one; \hline above
  // the row it heads, or below the last; booktabs' rules
  assert.equal(tab('\\begin{tabular}{|l|c|r|}\n\\hline\na & b & c \\\\\n\\hline\nd & e & f \\\\\n\\hline\n\\end{tabular}'),
    '<table data-line="2" class="jb-table jb-tabular"><tbody><tr class="jb-hl"><td class="jb-vl jb-vr">a</td><td class="jb-al-c jb-vr">b</td><td class="jb-al-r jb-vr">c</td></tr>'
    + '<tr class="jb-hl jb-hl-below"><td class="jb-vl jb-vr">d</td><td class="jb-al-c jb-vr">e</td><td class="jb-al-r jb-vr">f</td></tr></tbody></table>');
  assert.equal(tab('\\begin{tabular}{lr}\n\\toprule\nx & y \\\\\n\\midrule\n1 & 2 \\\\\n\\bottomrule\n\\end{tabular}'),
    '<table data-line="2" class="jb-table jb-tabular"><tbody><tr class="jb-top"><td>x</td><td class="jb-al-r">y</td></tr><tr class="jb-mid jb-bot-below"><td>1</td><td class="jb-al-r">2</td></tr></tbody></table>');
  // p{}, X and @{} as columns read; *{n}{…} repeated; a \multicolumn's own spec
  assert.match(tab('\\begin{tabular}{@{}p{2cm}|*{2}{c}@{}}\na & b & c \\\\\n\\multicolumn{3}{|r|}{w}\n\\end{tabular}'),
    /<tr><td class="jb-vr">a<\/td><td class="jb-al-c">b<\/td><td class="jb-al-c">c<\/td><\/tr><tr><td colspan="3" class="jb-al-r jb-vl jb-vr">w<\/td><\/tr>/);
  assert.match(tab('\\begin{tabularx}{\\textwidth}{lX}\na & b\n\\end{tabularx}'), /<tr><td>a<\/td><td>b<\/td><\/tr>/);
  // a proof's optional argument is its title, in place of Proof, with the period (a directive,
  // the raw environment, a document's)
  const titles = (html) => [...html.matchAll(/<div class="jb-blocktitle">([^<]*)/g)].map((m) => m[1]);
  assert.deepEqual(titles(renderDeck('# F\n\n@proof[Proof of the lemma]\nx\n@end\n\n@proof\ny\n@end\n\n\\begin{proof}[Sketch]\nz\n\\end{proof}\n')),
    ['Proof of the lemma.', 'Proof.', 'Sketch.']);
  assert.deepEqual(titles(renderDeck('---\ndocumentclass: article\n---\n@proof[Of it]\nx\n@end\n')), ['Of it.']);
  // two maths environments on consecutive lines: one paragraph to LaTeX, and closer than two
  // paragraphs' displays; a blank line between them is a paragraph break (jimbeamer's #60)
  const joined = (src) => [...renderDeck(`# F\n\n${src}`).matchAll(/class="(jb-joined )?jb-math jb-math-display/g)].map((m) => !!m[1]);
  assert.deepEqual(joined('\\begin{equation}\na\n\\end{equation}\n\\begin{align*}\nb\n\\end{align*}\n'), [false, true]);
  assert.deepEqual(joined('\\begin{equation}\na\n\\end{equation}\n\n\\begin{align*}\nb\n\\end{align*}\n'), [false, false]);
  assert.deepEqual(joined('\\begin{equation}\na\n\\end{equation}\ntext\n\\begin{equation}\nb\n\\end{equation}\n'), [false, false]);
  assert.deepEqual(joined('$$a$$\n\n\\begin{equation}\nb\n\\end{equation}\n'), [false, false]);
});

test('a lettered list after a numbered one (and the other way round) is a list of its own, as jimbeamer has it', () => {
  const lists = (src) => [...renderDeck(`# L\n\n${src}`).matchAll(/<ol( class="[^"]*")?[^>]*>/g)].map((m) => m[1] ?? '');
  assert.deepEqual(lists('1. one\n2. two\n\n(a) x\n(b) y\n'), ['', ' class="jb-ol-lower-alpha"']);
  assert.deepEqual(lists('(a) x\n(b) y\n\n1. one\n'), [' class="jb-ol-lower-alpha"', '']);
  assert.deepEqual(lists('1. one\n   (a) in\n2. two\n'), ['', ' class="jb-ol-lower-alpha"']);
  assert.equal((renderDeck('# L\n\n1. one\n\n(a) x\n').match(/<li/g) || []).length, 2);
});

test('a document\'s columns are paracol\'s: side by side, the widths scaled to fill the line', () => {
  const cols = (html) => [...html.matchAll(/<div class="jb-columns( jb-paracol)?"[^>]*>|<div class="jb-column"(?: data-jb-width="([^"]*)")?/g)]
    .map((m) => (m[0].includes('jb-columns') ? (m[1] ? 'paracol' : 'minipages') : m[2] ?? ''));
  assert.deepEqual(cols(article('@columns\n@column 0.4\nleft\n@column 60%\nright\n@end columns\n')), ['paracol', '40%', '60%']);
  for (const [ws, out] of [[['0.5', '0.5'], ['50%', '50%']], [['0.3', '0.3', '0.3'], ['33.33%', '33.33%', '33.33%']],
    [['0.2', '0.6'], ['25%', '75%']], [['30%', '0.6'], ['33.33%', '66.67%']], [['1', '1'], ['50%', '50%']]]) {
    assert.deepEqual(cols(article(`@columns\n${ws.map((w) => `@column ${w}\nx\n`).join('')}@end columns\n`)), ['paracol', ...out], ws.join());
  }
  // what paracol cannot take is minipages, at the widths given
  for (const [src, out] of [
    ['@columns\n@column 4cm\nx\n@column 0.5\ny\n@end columns\n', null],
    ['@columns\n@column{0.3\\textwidth}\nx\n@column 0.5\ny\n@end columns\n', ['30%', '50%']],
    ['@columns\n@column\nx\n@column 0.5\ny\n@end columns\n', ['', '50%']],
    ['@columns\n@column 0.5\nx\n@end columns\n', ['50%']],
    ['@columns\ntext first\n@column 0.5\nx\n@column 0.5\ny\n@end columns\n', ['50%', '50%']],
    ['@block T\n@columns\n@column 0.3\nx\n@column 0.3\ny\n@end columns\n@end block\n', ['30%', '30%']],
    ['@note\n@columns\n@column 0.5\nx\n@column 0.5\ny\n@end columns\n@end note\n', ['50%', '50%']],
  ]) {
    const c = cols(article(src));
    assert.equal(c[0], 'minipages', src);
    if (out) assert.deepEqual(c.slice(1), out, src);
  }
  // paracol cannot nest, so columns in a column are minipages; written straight in, though, the
  // inner `@column` closes the outer one (a sibling closes whatever is open, as in jimbeamer,
  // whose output is the same: three columns of paracol's, the inner @columns left empty)
  assert.deepEqual(cols(article('@columns\n@column 0.5\n@columns\n@column 0.5\nx\n@column 0.5\ny\n@end columns\n@column 0.5\nz\n@end columns\n')),
    ['paracol', '33.33%', 'minipages', '33.33%', '33.33%', '50%']);
  // an @if is no box; a list item is no box either
  assert.deepEqual(cols(article('@if yes\n@columns\n@column 0.5\nx\n@column 0.5\ny\n@end columns\n@end if\n', 'yes: true\n'))[0], 'paracol');
  assert.deepEqual(cols(article('* item\n\n  @columns\n  @column 0.5\n  x\n  @column 0.5\n  y\n  @end columns\n'))[0], 'paracol');
  // a deck's are beamer's, as given
  assert.deepEqual(cols(renderDeck('# A\n\n@columns\n@column 0.2\nx\n@column 0.6\ny\n@end columns\n')), ['minipages', '16.88cqw', '50.63cqw']);
});

test('a document refuses what only a slide means: each one named, and marked where it is', () => {
  for (const [body, construct] of [
    ['a \\pause b\n', '\\pause'],
    ['a\n\n\\pausex\n\nb\n', '\\pausex'],
    ['* a\n\\pausex\n* b\n', '\\pausex'],
    ['a \\only<2>{b}\n', '\\only<2>'],
    ['a \\uncover{b}\n', '\\uncover'],
    ['a \\alert{b}\n', '\\alert'],
    ['a \\note{b}\n', '\\note'],
    ['* \\item<2-> a\n', '\\item<2->'],
    ['a \\textbf<3>{b}\n', '\\textbf<3>'],
    ['\\begin{center}\n\\includegraphics<2>{f}\n\\end{center}\n', '\\includegraphics<2>'],
    ['\\begin{itemize}[<+->]\n\\item a\n\\end{itemize}\n', '[<+->]'],
    ['\\begin{itemize}\n\\item<3> a\n\\end{itemize}\n', '\\item<3>'],
    ['\\begin{block}<2>{T}\na\n\\end{block}\n', '\\begin{block}<2>'],
    ['\\begin{frame}\na\n\\end{frame}\n', '\\begin{frame}'],
    ['\\begin{overprint}\na\n\\end{overprint}\n', '\\begin{overprint}'],
    ['@block<2> T\na\n@end\n', '@block<2>'],
    ['@uncover<3>\na\n@end\n', '@uncover<3>'],
    ['@only\na\n@end\n', '@only'],
    ['@alert\na\n@end\n', '@alert'],
    ['@onlyenv\na\n@end\n', '@onlyenv'],
    ['@itemize[<+->]\n* a\n@end\n', '[<+->]'],
    ['\\setbeamercolor{x}{fg=red}\n', '\\setbeamercolor'],
  ]) {
    const html = article(body);
    assert.deepEqual(refused(html), [construct], body);
    assert.match(html, /jb-slideonly|jb-errorblock"[^>]*>'/, body);
    // the same in a deck is a slide's, and fine
    assert.doesNotMatch(renderDeck(`# A\n\n${body}`), /jb-error/, body);
  }
  // where it stands: the construct marked, with jimbeamer's words
  assert.match(article('a \\pause b\n'), /<p data-line="6">a <span class="jb-error jb-slideonly" title="'\\pause' is for slides, and a document has none: jimbeamer stops, and writes nothing\. Remove it, or keep it inside an @if\.">\\pause<\/span> b<\/p>/);
  assert.match(article('@block<2> T\na\n@end\n'), /<div class="jb-error jb-errorblock" data-line="6">'@block&lt;2&gt;' is for slides[^<]*<\/div><div class="jb-block jb-plainblock" data-line="6">/);
  assert.match(article('\\begin{frame}\na\n\\end{frame}\n'), /<div data-line="6" class="jb-error jb-errorblock">'\\begin\{frame\}' is for slides/);
  assert.match(article('a \\alert{b}\n'), /<span class="jb-error jb-slideonly" title="[^"]*"><span class="jb-alert">b<\/span><\/span>/);
  // all of them at once, in order, a command named once (with its overlay)
  assert.deepEqual(refused(article('a \\pause b\n\n@block<2> T\nc\n@end\n\nd \\only<3>{e} and again \\pause\n')), ['\\pause', '@block<2>', '\\only<3>']);
  // in the title too
  assert.deepEqual(refused(renderDeck('---\ndocumentclass: article\ntitle: A \\alert{B}\n---\n\n# A\n')), ['\\alert']);
});

test('a document does not refuse what an article can mean: code, maths, an @if branch not taken, prose shaped like an overlay', () => {
  for (const body of [
    'a line\\\\pause on\n',
    '$a<2$ and $b \\le 3$\n',
    '`\\pause` and `\\item<2>`\n',
    '```latex\n\\pause\n\\item<2>\n```\n',
    '\\begin{lstlisting}\n\\pause\n\\end{lstlisting}\n',
    '@if slides\n\\pause\n@end if\n',
    '@ifnot slides\na\n@else\n\\pause\n@end ifnot\n',
    '% \\pause\na\n',
    '\\begin{tabular}{l}\n$a < b$ \\\\\n\\end{tabular}\n',
    '@columns\n@column 0.5\na\n@column 0.5\nb\n@end columns\n',
    'hearts \\ldots<3> and \\LaTeX<2>\n',
    '\\begin{tabular}{l}\n\\ldots<3> \\\\\n\\end{tabular}\n',
    '@note\nn\n@end\n',
    '@block\nb\n@end\n',
    '@theorem[T]\nt\n@end\n',
  ]) {
    const html = article(body);
    assert.deepEqual(refused(html), [], body);
    assert.doesNotMatch(html, /jb-slideonly|jb-errorblock/, body);
  }
  // an @if branch not taken is still shown, dimmed, but nothing in it is an error
  assert.match(article('@if slides\na \\pause b\n@end if\n'), /<div class="jb-skipped">[\s\S]*a {1,2}b/);
  // \alert written by jimbeamer itself (a highlight, a span) is no error of jimbeamer's, but the
  // article does not define it: LaTeX stops there
  const hl = article('==x== and [y]{.alert}\n', 'highlight: alert\n');
  assert.deepEqual(refused(hl), []);
  assert.equal(hl.match(/<span class="jb-error" title="\\alert is beamer's, and a document does not define it[^"]*"><span class="jb-alert">/g).length, 2);
});

test('a document\'s @note is a box titled Note; its theorems are amsthm\'s, all numbered on one counter but the proof', () => {
  assert.match(article('@note mind the gap\nn\n@end\n'), /<div class="jb-block jb-docnote" data-line="6"><div class="jb-blocktitle">Note<\/div><div class="jb-blockbody"><p data-line="6">mind the gap\nn<\/p><\/div><\/div>/);
  assert.match(article('@note[item]\nn\n@end\n'), /<div class="jb-block jb-docnote" data-line="6"><div class="jb-blocktitle">Note<\/div><div class="jb-blockbody"><p data-line="7">n<\/p><\/div><\/div>/);
  // a deck's is a speaker's note, as before
  assert.match(renderDeck('# A\n\n@note[item]\nn\n@end\n'), /<div class="jb-note" data-line="2"><span class="jb-tag">note\[item\]<\/span>/);
  const thm = article('@theorem\na\n@end\n@remark\nb\n@end\n@proposition\nc\n@end\n@proof\nd\n@end\n@claim\ne\n@end\n@definition\nf\n@end\n');
  assert.deepEqual([...thm.matchAll(/<div class="jb-block (jb-theorem[^"]*)"[^>]*><div class="jb-blocktitle">([^<]*)</g)].map((m) => `${m[1]}: ${m[2]}`), [
    'jb-theorem jb-thm-theorem: Theorem 1', 'jb-theorem jb-thm-remark jb-thm-upright: Remark 2', 'jb-theorem jb-thm-proposition: Proposition 3',
    'jb-theorem jb-thm-proof: Proof.', 'jb-theorem jb-thm-claim: Claim 4', 'jb-theorem jb-thm-definition jb-thm-upright: Definition 5']);
});

const PIPE_TABLE = '| Tool   | Kind     | Paths |\n|:-------|:--------:|------:|\n| KLEE   | symbolic |  1024 |\n| `angr` | concolic |    17 |\n';

test('a pipe table: a booktabs tabular, centred, its columns aligned by the colons; in a deck and a document', () => {
  for (const html of [renderDeck(`# S\n\n${PIPE_TABLE}`), article(PIPE_TABLE)]) {
    assert.match(html, /<table data-line="\d+" class="jb-pipe">\n<thead>\n<tr><th align="left">Tool<\/th><th align="center">Kind<\/th><th align="right">Paths<\/th><\/tr>\n<\/thead>\n<tbody>\n<tr><td align="left">KLEE<\/td><td align="center">symbolic<\/td><td align="right">1024<\/td><\/tr>\n<tr><td align="left"><code>angr<\/code><\/td>/);
    assert.doesNotMatch(html, /jb-pipe-wide|\uE000/);
  }
  // no colon is left (th:not([align]) in the CSS)
  assert.match(renderDeck('# S\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n'), /<tr><th>a<\/th><th align="right">b<\/th><\/tr>/);
  // directly under a line of text, as on GitHub
  assert.match(renderDeck(`# S\n\nSome text\n${PIPE_TABLE}`), /<p data-line="2">Some text<\/p>\n<table data-line="3" class="jb-pipe">/);
  // not a table: a pipe in prose, no delimiter row, a delimiter row of another width
  for (const src of ['a | b\n\nc\n', '| a | b |\n| c | d |\n', '| a | b |\n|---|\n']) assert.doesNotMatch(renderDeck(`# S\n\n${src}`), /<table/, src);
  // a row with too few cells is padded, one with too many cut short
  assert.match(renderDeck('# S\n\n| a | b |\n|---|---|\n| 1 |\n| 2 | 3 | 4 |\n'), /<tr><td>1<\/td><td><\/td><\/tr>\n<tr><td>2<\/td><td>3<\/td><\/tr>/);
});

test('a pipe table wraps, across the line, when a row is wider than 72 characters as written; a blank header is left out', () => {
  const row = (n) => `| ${'w'.repeat(n)} | x |\n`;
  const wide = (src) => /class="jb-pipe jb-pipe-wide"/.test(renderDeck(`# S\n\n${src}\ntext\n`));
  // (jimbeamer counts the row's line end: 72 characters and the newline are too wide)
  assert.ok(!wide(`| a | b |\n|---|---|\n${row(63)}`));
  assert.ok(wide(`| a | b |\n|---|---|\n${row(64)}`));
  assert.ok(wide(`| ${'h'.repeat(80)} | b |\n|---|---|\n| c | x |\n`), 'the header counts');
  assert.ok(!wide(`| a | b |\n|${'-'.repeat(80)}|---|\n| c | x |\n`), 'the delimiter row does not');
  assert.ok(wide(`* i\n\n  | a | b |\n  |---|---|\n  ${row(64)}`), 'a list\'s indentation does not count');
  assert.ok(!wide(`* i\n\n  | a | b |\n  |---|---|\n  ${row(63)}`));
  const blank = renderDeck('# S\n\n|   |   |\n|---|---|\n| a | b |\n');
  assert.match(blank, /<table data-line="2" class="jb-pipe">\n<tbody>\n<tr><td>a<\/td><td>b<\/td><\/tr>/);
});

test('a pipe table\'s cells: the row split at | first, in maths and code too; \\| keeps one; inline Markdown', () => {
  const cell = (c) => renderDeck(`# S\n\n| h | i |\n|---|---|\n| ${c} | z |\n`).match(/<tbody>\n<tr><td>([\s\S]*?)<\/td><td>z<\/td><\/tr>/)?.[1];
  assert.equal(cell('a & b'), 'a &amp; b');
  assert.match(cell('$a \\| b$'), /^<span class="jb-math" title="\$a \| b\$">.*<mo[^>]*>\|<\/mo>/);
  assert.equal(cell('`a \\| b`'), '<code>a | b</code>');
  assert.match(cell('**bold** and $x^2$'), /^<strong>bold<\/strong> and <span class="jb-math"/);
  assert.equal(cell('\\hlbl{a}'), '<span class="jb-hl jb-c-blue">a</span>');
  // a | in maths ends the cell: $a | b$ is two cells, `$a` and `b$`
  assert.match(renderDeck('# S\n\n| h | i | j |\n|---|---|---|\n| $a | b$ | z |\n'), /<tr><td>\$a<\/td><td>b\$<\/td><td>z<\/td><\/tr>/);
});

// ---- macros of the deck's own (\newcommand and its kin)

/** A formula's MathML, without its annotation (the TeX as written). */
// (the formulas without their TeX, and without the class a deck's single letters may carry)
const mathml = (html) => html.replace(/<annotation[^>]*>[^<]*<\/annotation>/g, '').replace(/<mi class="jb-v" mathvariant="normal">/g, '<mi>');

test('macros: from header-includes, then the @preamble blocks, in text and maths, the title too', () => {
  const deck = [
    '---', 'title: Sets of $\\R$', 'header-includes:', '  - \\newcommand{\\R}{\\mathbb{R}}', '  - \\DeclareMathOperator{\\rank}{rank}',
    '  - \\newcommand{\\eg}{for instance}', '---', '@preamble', '\\renewcommand{\\eg}{e.g.\\xspace}',
    '\\newcommand{\\todo}[1]{\\textcolor{red}{TODO: #1}}', '% \\newcommand{\\commented}{no}', '\\newcommand{\\pair}[2][0]{(#1, #2)}', '@end preamble',
    '# One', 'Say \\eg here, \\todo{fix **this**}, $x \\in \\R$, $\\rank A$ and $\\pair{b}$, $\\pair[a]{b}$.',
    '* \\todo{in a list} \\commented',
  ].join('\n');
  const html = renderDeck(deck);
  const s = slides(html);
  assert.match(text(s[0].body), /Sets of ℝ/);
  // the header-includes' \eg, redefined by the @preamble: what the preamble says last wins
  assert.match(text(s[1].body), /Say e\.g\. here, TODO: fix \*\*this\*\*, /);
  assert.match(s[1].body, /<span class="jb-hl jb-c-red">TODO: fix \*\*this\*\*<\/span>/);
  assert.match(mathml(s[1].body), /<mi>𝑥<\/mi>|<mi>x<\/mi><mo[^>]*>∈<\/mo><mi>ℝ<\/mi>/);
  // \DeclareMathOperator is an operator as \sin is
  const op = (tex) => mathml(renderDeck(`---\nheader-includes: \\DeclareMathOperator{\\Rk}{Rk}\n---\n# F\n$${tex}$`)).match(/<math>[\s\S]*?<\/math>/)[0];
  assert.equal(op('\\Rk A'), op('\\sin A').replace('sin', 'Rk'));
  assert.match(mathml(s[1].body), /\(<\/mo><mn>0<\/mn>[\s\S]*?<mi>b<\/mi>[\s\S]*?\(<\/mo><mi>a<\/mi>/);
  // a commented definition is no definition; one in a list item is used as in prose
  assert.match(s[1].body, /<li[^>]*><span class="jb-hl jb-c-red">TODO: in a list<\/span> <code class="jb-tex"[^>]*>\\commented<\/code><\/li>/);
});

test('macros: a definition in the body shows nothing; it holds from where it is, in the frame that has it', () => {
  const html = renderDeck([
    '# One {.fragile}', 'Before \\later and $\\later$.', '\\newcommand{\\later}{L}', '\\newcommand{\\twice}[1]{#1{#1}}',
    '\\def\\tri#1{#1#1#1}', '', 'After \\later, $\\later$, \\twice{ab} \\tri x.', '',
    '\\newcommand{\\multi}[1]{%', '  [#1]%', '}', '\\multi{m}',
    '# Two', 'Not here: \\later.', '\\gdef\\everywhere{G}',
    '# Three', 'But \\everywhere.',
  ].join('\n'));
  const s = slides(html);
  assert.equal(text(mathml(s[0].body)), 'OneBefore \\later and \\later. After L, L, abab xxx. [m]1');
  // nothing of the definitions on the slide, not even an empty paragraph
  assert.doesNotMatch(s[0].body, /newcommand|<p[^>]*>\s*<\/p>|jb-latexline/);
  // used before: as LaTeX has it, undefined (here: shown as written)
  assert.match(s[0].body, /Before <code class="jb-tex"[^>]*>\\later<\/code>/);
  assert.match(s[0].body, /<mtext class="tex-unknown">\\later<\/mtext>/);
  // a frame is a group: its definitions end with it, but for \gdef's
  assert.match(s[1].body, /Not here: <code class="jb-tex"[^>]*>\\later<\/code>/);
  assert.equal(text(s[2].body), 'ThreeBut G.3');
});

test('macros: as jimbeamer writes the line, and LaTeX then reads it: a span, a # in a frame that is not fragile', () => {
  // jimbeamer reads [2]{(#1, #2)} as a bracketed span: LaTeX gets \newcommand{\pair}2 (as checked against its output)
  const span = slides(renderDeck('# F {.fragile}\n\\newcommand{\\pair}[2]{(#1, #2)}\n$\\pair{a}{b}$'))[0].body;
  assert.match(span, /<p data-line="1"><span class="jb-error" title="jimbeamer reads \[text\]\{…\} as a bracketed span, so LaTeX gets \\newcommand\{\\pair\}2: /);
  assert.match(mathml(span), /<mn>2<\/mn><mi>a<\/mi><mi>b<\/mi>/);
  // a body with a brace in it is no span
  assert.doesNotMatch(renderDeck('# F {.fragile}\n\\newcommand{\\pair}[2]{(#1, {#2})}'), /jb-error/);
  // in a frame that is not fragile, its body is beamer's argument first: #1 is an error, ##1 right
  const hash = renderDeck('# F\n\\newcommand{\\todo}[1]{\\textbf{#1}}\n\\todo{x}');
  assert.match(hash, /jb-error" title="in a frame that is not fragile LaTeX stops at #1 \(Illegal parameter number\)/);
  assert.match(hash, /<strong>x<\/strong>/);
  const doubled = renderDeck('# F\n\\newcommand{\\todo}[1]{\\textbf{##1}}\n\\todo{x}');
  assert.doesNotMatch(doubled, /jb-error/);
  assert.match(doubled, /<strong>x<\/strong>/);
  // in a document, or the @preamble, a # is a #
  assert.doesNotMatch(renderDeck('---\ndocumentclass: article\n---\n\\newcommand{\\todo}[1]{\\textbf{#1}}\n\\todo{x}'), /jb-error/);
  // \DeclareMathOperator in the body: LaTeX allows it only in the preamble
  const late = renderDeck('# F\n\\DeclareMathOperator{\\Rk}{Rk}\n$\\Rk A$');
  assert.match(late, /jb-error" title="\\DeclareMathOperator\{\\Rk\}: can be used only in the preamble"/);
  assert.match(late, /<mtext class="tex-unknown">\\Rk<\/mtext>/);
  // \newcommand of a macro defined: LaTeX's error, and the first one stays
  const twice = renderDeck('---\nheader-includes: \\newcommand{\\R}{\\mathbb{R}}\n---\n# F\n\\newcommand{\\R}{X}\n$\\R$');
  assert.match(twice, /jb-error" title="\\newcommand\{\\R\}: \\R is already defined/);
  assert.match(mathml(twice), /<mi>ℝ<\/mi>/);
  // \providecommand defines only what is not; \renewcommand of a known command wins
  const known = renderDeck('# F {.fragile}\n\\providecommand{\\Pp}{P}\\providecommand{\\N}{\\mathbb{N}}\\providecommand{\\N}{X}\n\\renewcommand{\\emph}[1]{\\textbf{#1}}\n\\renewcommand{\\vec}[1]{\\mathbf{#1}}\n\\emph{e} $\\N \\vec v$ \\Pp.');
  assert.match(known, /<strong>e<\/strong>/);
  assert.match(mathml(known), /<mi>ℕ<\/mi><mi>𝐯<\/mi>/);
  assert.match(known, /<\/span> P\.<\/p>/);
});

test('macros: a control word takes the spaces after it, as in LaTeX (hence \\xspace, or \\eg{})', () => {
  const html = renderDeck('---\nheader-includes: \\newcommand{\\eg}{e.g.}\n---\n# F\n\\eg here, \\eg{} there, \\eg\nnext');
  assert.match(text(slides(html)[0].body), /e\.g\.here, e\.g\. there, e\.g\.\s?next/);
});

test('macros: their scope is LaTeX\'s: a frame, an environment, a formula; a document\'s body is one', () => {
  const doc = slides(renderDeck('x')).length; // (a deck)
  assert.equal(doc, 1);
  const html = renderDeck([
    '---', 'documentclass: article', '---', '# Intro', '\\newcommand{\\a}{A}', 'Use \\a.',
    '@theorem', '\\newcommand{\\inner}{I}', 'In \\inner.', '@end', 'Out \\inner.',
    '\\begin{center}', '\\newcommand{\\env}{E}\\env', '\\end{center}', 'Then \\env.',
    'Maths: $\\newcommand{\\q}{Q}\\q$ and $\\q$.',
    '@if nothing', '\\newcommand{\\skipped}{S}', '@end', 'And \\skipped.',
    '# Later', 'Still \\a.',
  ].join('\n'));
  const t = text(html);
  assert.match(t, /Use A\./);
  assert.match(t, /In I\./);
  assert.match(t, /Out \\inner\./);
  assert.match(t, /\bE Then \\env\./);
  assert.match(mathml(html), /<mi>Q<\/mi>[\s\S]*<mtext class="tex-unknown">\\q<\/mtext>/);
  assert.match(t, /And \\skipped\./);
  assert.match(t, /Still A\./);
});

test('macros: of the deck\'s own as a span\'s class or a highlight; not as a stand-in for one that would break the markup', () => {
  const html = renderDeck([
    '---', 'highlight: todo', 'header-includes: |', '  \\newcommand{\\todo}[1]{\\textcolor{red}{#1}}', '  \\newcommand{\\twice}[1]{#1#1}', '  \\newcommand{\\inmath}[1]{$#1$}', '---',
    '# F', '[fix *it*]{.todo} ==mark== [x]{.twice} [y]{.inmath}',
  ].join('\n'));
  const body = slides(html)[0].body;
  assert.match(body, /<span class="jb-hl jb-c-red">fix <em>it<\/em><\/span> <span class="jb-hl jb-c-red">mark<\/span>/);
  // a macro that repeats its argument, or puts it in maths, is shown as the class's macro
  assert.match(body, /<code class="jb-tex">\\twice\{<\/code>x<code class="jb-tex">\}<\/code>/);
  assert.match(body, /<code class="jb-tex">\\inmath\{<\/code>y<code class="jb-tex">\}<\/code>/);
  assert.deepEqual(problems(html), []);
});

test('macros: one that never stops, or makes too much, is an error in its place, at once', () => {
  const names = Array.from({ length: 41 }, (_, k) => `\\bb${'I'.repeat(k)}`);
  const doubling = `\\def${names[0]}{x}${names.slice(1).map((n, k) => `\\def${n}{${names[k]}${names[k]}}`).join('')}`;
  const deck = ['---', 'header-includes:', '  - \\def\\a{\\a\\a}', `  - ${doubling}`, '---',
    '# F', 'Text \\a then $\\a + 1$ and \\bbIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIIII end.', '[x]{.a} \\textbf{\\a}'].join('\n');
  const t0 = performance.now();
  const html = renderDeck(deck);
  assert.ok(performance.now() - t0 < 3000);
  assert.ok(html.length < 50000, `${html.length}`);
  const body = slides(html)[0].body;
  assert.match(body, /Text <span class="jb-error" title="\\a: macros nested over 100 deep">\\a: macros nested over 100 deep<\/span>then/);
  assert.match(body, /<mtext class="tex-error"[^>]*>\\a: macros nested over 100 deep<\/mtext><mo[^>]*>\+<\/mo><mn>1<\/mn>/);
  assert.match(body, /and <span class="jb-error" title="\\bbI{40}: expands to over 20000 tokens">[^<]*<\/span>end\./);
  assert.match(body, /<strong><span class="jb-error"/);
  // many uses of it: each one at once
  const many = `---\nheader-includes: \\def\\a{\\a\\a}\n---\n# F\n${'\\a $\\a$ '.repeat(500)}`;
  const t1 = performance.now();
  renderDeck(many);
  assert.ok(performance.now() - t1 < 3000);
});

test('macros: what they make is escaped as typed text is', () => {
  const html = renderDeck([
    '---', 'header-includes: |', '  \\newcommand{\\x}{<script>alert(1)</script> "q" & a}', '  \\newcommand{\\js}{\\href{javascript:alert(1)}{click}}',
    '  \\newcommand{\\link}[1]{\\href{#1}{go}}', '  \\newcommand{\\m}{\\text{</mtext><script>}}', '---',
    '# F', '\\x \\js \\link{javascript:alert(2)} \\link{https://example.org} $\\m$ [t]{.x}',
  ].join('\n'));
  assert.doesNotMatch(html, /<script|href="javascript/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &quot;q&quot; &amp; a/);
  assert.match(html, /click <a href="https:\/\/example.org">go<\/a>|<a href="https:\/\/example.org">go<\/a>/);
  const { rest, wrong } = withoutOwnMath(html);
  assert.deepEqual([...problems(rest), ...wrong], []);
});

test('macros: linear time, uses and definitions by the thousand', () => {
  const word = (k) => { let s = ''; do { s += String.fromCharCode(97 + (k % 26)); k = Math.floor(k / 26); } while (k); return s; };
  const pre = '---\nheader-includes: |\n  \\newcommand{\\R}{\\mathbb{R}}\n  \\newcommand{\\todo}[1]{\\textcolor{red}{#1}}\n  \\def\\a{\\a\\a}\n---\n';
  const inputs = {
    uses: (n) => `${pre}# F\n${'\\todo{x} $\\R$ \\R [y]{.todo} '.repeat(n)}`,
    'definitions in the body': (n) => `${pre}# F {.fragile}\n${Array.from({ length: n }, (_, k) => `\\newcommand{\\m${word(k)}}[1]{#1}\n\\m${word(k)}{x}`).join('\n')}`,
    'definitions in the preamble': (n) => `---\nheader-includes: |\n${Array.from({ length: n }, (_, k) => `  \\newcommand{\\m${word(k)}}{x}`).join('\n')}\n---\n# F\n\\ma`,
    'frames each with its own': (n) => `${pre}${Array.from({ length: n / 10 }, (_, k) => `# F${k}\n\\newcommand{\\f}{${k}}\n\\f $\\f$`).join('\n')}`,
    bombs: (n) => `${pre}# F\n${'\\a $\\a$ '.repeat(n)}`,
    'unclosed definitions': (n) => `${pre}# F\n${'x \\newcommand{\\z}{'.repeat(n)}`,
    'unclosed definition lines': (n) => `${pre}# F\n${'\\newcommand{\\z}{\n'.repeat(n / 10)}`,
  };
  for (const [label, make] of Object.entries(inputs)) {
    assertLinear(`macros: ${label}`, (n) => {
      const s = make(n);
      return () => renderDeck(s);
    }, { n: 2000 });
  }
});

test('an unknown macro with an unclosed option or overlay: as written, in linear time (#130)', () => {
  // each \foo used to read the rest of its line for the ']' (or '>'): seconds for a line of them
  const inputs = {
    'a line of \\foo[': (n) => '\\foo['.repeat(n),
    '\\foo[ and words': (n) => '\\foo[ a '.repeat(n),
    'words, then \\foo[ and words': (n) => `x ${'\\foo[ a '.repeat(n)}`,
    'a line of \\foo<': (n) => '\\foo< a '.repeat(n),
    'closed far away': (n) => `${'\\foo[ a '.repeat(n)}]`,
  };
  for (const [label, make] of Object.entries(inputs)) {
    assertLinear(label, (n) => {
      const [deck, document] = [`# F\n${make(n)}`, `---\ndocumentclass: article\n---\n# F\n${make(n)}`];
      return () => { renderDeck(deck); renderDeck(document); };
    }, { n: 6000 });
  }
  assert.match(renderDeck('# F\nx \\foo[a \\bar[b] c'), /<code class="jb-tex"[^>]*>\\foo\[a \\bar\[b\]<\/code> c/);
  assert.match(renderDeck('# F\n\\foo[a\nb] c'), /<code class="jb-tex"[^>]*>\\foo<\/code>\[a/);
});

test('macroEnd: where the regular expression for a macro call ends, on random text', () => {
  const BRACED = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`;
  const re = new RegExp(String.raw`\\[A-Za-z@]+\*?(?:<[^>\n]*>)?(?:\[[^\]\n]*\])?(?:${BRACED})*`, 'y');
  const braced = new RegExp(BRACED, 'y');
  const parts = ['\\', 'a', 'b@', '*', '<', '>', '[', ']', '{', '}', ' ', '\n', 'x'];
  let seed = 7;
  const rand = (k) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % k; };
  for (let t = 0; t < 3000; t++) {
    const s = Array.from({ length: 1 + rand(30) }, () => parts[rand(parts.length)]).join('');
    // (forwards, as a scan asks, then in any order: what was found once must not mislead)
    for (const i of [...s].map((_, k) => k).concat(Array.from({ length: 10 }, () => rand(s.length)))) {
      re.lastIndex = i;
      const want = re.test(s) ? re.lastIndex : -1;
      assert.equal(macroEnd(s, i, braced), want, `${JSON.stringify(s)} at ${i}`);
    }
  }
});

// ---------------------------------------------------------------- space

/** A one-frame deck's body (4:3, 11 pt: a slide 128 mm wide). */
const frameBody = (src, opts = '') => slides(renderDeck(`---\ntitle: x\ntitlepage: false\n---\n# S${opts}\n\n${src}`))[0].body;
const cqwPerPt = 2540 / 72.27 / 128;
const near = (a, b) => Math.abs(a - b) < 0.002;

test('space: \\vspace alone on a line is a block between paragraphs, its length in the slide\'s scale', () => {
  const body = frameBody('A\n\n\\vspace{1cm}\n\nB\n\n\\vspace*{-2mm}\n\nC');
  const [one, two] = [...body.matchAll(/<div data-line="(\d+)" class="jb-vspace" data-jb-vspace="(-?[\d.]+)cqw"><\/div>/g)];
  assert.ok(one && two, body);
  assert.ok(near(+one[2], 10 / 1.28) && near(+two[2], -2 / 1.28), `${one[2]} ${two[2]}`);
  assert.equal(+one[1] + 4, +two[1]);
  assert.match(body, /<p data-line="\d+">A<\/p>\s*<div data-line[^>]*jb-vspace[\s\S]*<p data-line="\d+">B<\/p>/);
  assert.doesNotMatch(body, /jb-latexline/);
});

test('space: every unit, the lengths LaTeX names, factors, and rubber at its natural size', () => {
  const len = (arg) => (frameBody(`\\vspace{${arg}}`).match(/data-jb-vspace="([^"]*)"/) || [])[1];
  const pt = (arg) => parseFloat(len(arg)) / cqwPerPt;
  for (const [arg, want] of [['10pt', 10], ['72bp', 72.27], ['25.4mm', 72.27], ['1in', 72.27], ['2.54cm', 72.27], ['1pc', 12],
    ['1157dd', 1238], ['65536sp', 1], ['.5pt', 0.5], ['- 3pt', -3], ['+3pt', 3], ['3pt plus 1pt minus 2pt', 3],
    ['2\\smallskipamount', 6], ['\\medskipamount', 6], ['\\bigskipamount', 12]]) {
    assert.ok(Math.abs(pt(arg) - want) < 0.02 * Math.max(1, Math.abs(want) / 10), `${arg}: ${pt(arg)}`);
  }
  assert.equal(len('1em plus 2pt minus 1pt'), '1em');
  assert.equal(len('2ex'), '0.888em');
  assert.equal(len('-.5\\baselineskip'), '-0.5lh');
  assert.equal(len('\\parskip'), '0em');
  // the text's width as the slide's (the text is 108 of the slide's 128 mm), and its height
  assert.ok(near(parseFloat(len('0.5\\textwidth')), 50 * 108 / 128), len('0.5\\textwidth'));
  assert.match(len('\\textheight'), /^[\d.]+cqw$/);
  for (const [s, want] of [['\\smallskip', 3], ['\\medskip', 6], ['\\bigskip', 12]]) {
    assert.ok(near(parseFloat(frameBody(s).match(/data-jb-vspace="([^"]*)"/)[1]), want * cqwPerPt), s);
  }
});

test('space: a length this page cannot read is shown as written, and marked', () => {
  for (const arg of ['\\mylen', '1furlong', '2', '1cm + 2pt', '0pt plus -1fill']) {
    const body = frameBody(`A\n\n\\vspace{${arg}}\n\nB`);
    assert.match(body, /<span class="jb-vspace jb-unread"><code class="jb-tex" title="[^"]*cannot read">\\vspace\{/, arg);
    assert.doesNotMatch(body, /data-jb-vspace/, arg);
  }
  assert.match(frameBody('a \\hspace{\\foo} b'), /a <code class="jb-tex"[^>]*>\\hspace\{\\foo\}<\/code> b/);
});

test('space: \\vfill grows in a slide\'s body; \\vspace{\\fill} and \\stretch are fills too', () => {
  const body = frameBody('Top\n\n\\vfill\n\nBottom');
  assert.match(body, /<p data-line="\d+">Top<\/p>\s*<div data-line="\d+" class="jb-vfill"><\/div>\s*<p data-line="\d+">Bottom<\/p>/);
  assert.match(frameBody('\\vspace*{\\fill}'), /<div data-line="\d+" class="jb-vfill"><\/div>/);
  assert.match(frameBody('\\vspace{0pt plus 1fill}'), /class="jb-vfill"><\/div>/);
  assert.match(frameBody('\\vspace{\\stretch{2}}'), /class="jb-vfill" data-jb-grow="2"><\/div>/);
  // a line of space and nothing else: blocks, each (the first one carries the line)
  assert.match(frameBody('\\medskip\\vfill'), /<div data-line="\d+" class="jb-vspace" data-jb-vspace="[\d.]+cqw"><\/div><div class="jb-vfill"><\/div>/);
  // a document: as on a slide, though its paper has no foot to fill to
  assert.match(renderDeck('---\ndocumentclass: article\n---\nA\n\n\\vfill\n\nB'), /<div data-line="\d+" class="jb-vfill"><\/div>/);
});

test('space: in a list item, in a paragraph, and \\\\[len] in LaTeX', () => {
  assert.match(frameBody('- one\n\\vspace{3mm}\n- two'), /<li data-line="\d+">one\s*<span class="jb-vspace" data-jb-vspace="2.344cqw"><\/span><\/li>/);
  assert.match(frameBody('a\\vspace{1em}b'), /a<span class="jb-vspace" data-jb-vspace="1em"><\/span>b/);
  const center = frameBody('\\begin{center}\none\\\\[1cm]\ntwo\\\\*[-1ex]\nthree\\\\\nfour\\newline five\\linebreak[3] six\n\\end{center}');
  assert.match(center, /one<span class="jb-vspace" data-jb-vspace="7.813cqw"><\/span>\s*two<span class="jb-vspace" data-jb-vspace="-0.444em"><\/span>\s*three<br>\s*four<br>five<br>six/);
  // (in Markdown's text, \\ is an escaped backslash, as jimbeamer reads it)
  assert.match(frameBody('a\\\\[1ex] b'), /a\\\[1ex\] b/);
  assert.match(frameBody('\\begin{center}\na\\\\[\\mylen]b\n\\end{center}'), /a<br>b/);
});

test('space: \\hspace, its star, negative; \\quad & co.; \\hspace{\\fill}', () => {
  const body = frameBody('a\\hspace{1cm}b\\hspace*{2em}c\\hspace{-1em}d\\hspace{0.2\\textwidth}e\\hskip 3pt plus 1pt f\\kern-2pt g');
  assert.match(body, /a<span class="jb-hspace" data-jb-hspace="7.813cqw"><\/span>b<span class="jb-hspace" data-jb-hspace="2em"><\/span>c<span class="jb-hspace" data-jb-hspace="-1em"><\/span>d<span class="jb-hspace" data-jb-hspace="20%"><\/span>e<span class="jb-hspace" data-jb-hspace="[\d.]+cqw"><\/span> ?f<span class="jb-hspace" data-jb-hspace="-[\d.]+cqw"><\/span> ?g/);
  assert.match(frameBody('a\\quad b\\qquad c\\enspace d~e'), /a\u2003b\u2003\u2003c\u2002d\u00A0e/);
  assert.match(frameBody('a \\hspace{\\fill} b'), /<span class="jb-hline">a <span class="jb-hfill"> <\/span> b<\/span>/);
});

test('space: \\hfill makes its line a row that pushes what follows to the end of the line', () => {
  assert.match(frameBody('Left \\hfill Right'), /<p data-line="\d+"><span class="jb-hline">Left <span class="jb-hfill"> <\/span>Right<\/span><\/p>/);
  assert.match(frameBody('\\hfill Right'), /<span class="jb-hline"><span class="jb-hfill"> <\/span> ?Right<\/span>/);
  assert.match(frameBody('- a \\hfill b\n- c'), /<li data-line="\d+"><span class="jb-hline">a <span class="jb-hfill"> <\/span>b<\/span><\/li>/);
  // in LaTeX: only the line that has it, the others as they are (and no empty line after the row)
  const center = frameBody('\\begin{center}\nx\\\\\ny \\hfill z\\\\\nw\n\\end{center}');
  assert.match(center, /<p>x<br><span class="jb-hline">\s*y <span class="jb-hfill"> <\/span>z<\/span>\s*w<\/p>/);
  // a fill inside a group is a space where it is
  assert.match(frameBody('\\textbf{a \\hfill b}'), /<strong>a <span class="jb-hfill"> <\/span>b<\/strong>/);
  assert.doesNotMatch(frameBody('\\textbf{a \\hfill b}'), /jb-hline/);
});

test('space: \\rule, phantoms, \\noindent, \\indent', () => {
  assert.match(frameBody('\\noindent\\rule{\\linewidth}{0.4pt}'), /<span class="jb-rule" data-jb-width="100%" data-jb-height="0.11cqw"><\/span>/);
  assert.match(frameBody('x \\rule[1pt]{2cm}{1em} y'), /x <span class="jb-rule" data-jb-width="15.625cqw" data-jb-height="1em"><\/span> y/);
  assert.match(frameBody('a\\phantom{bc}d\\hphantom{e}\\vphantom{f}'), /a<span class="jb-phantom" aria-hidden="true">bc<\/span>d<span class="jb-hphantom" aria-hidden="true">e<\/span><span class="jb-vphantom" aria-hidden="true">f<\/span>/);
  assert.match(frameBody('\\noindent text \\indent more'), /<p data-line="\d+">\s*text\s+more<\/p>/);
});

test('space: a document\'s lengths are in ems of its type, \\textwidth its text\'s', () => {
  const len = (src, cls = '10pt') => renderDeck(`---\ndocumentclass: article\nclassoption: ${cls}\n---\n${src}`).match(/data-jb-[hv]space="([^"]*)"/)[1];
  assert.equal(len('\\vspace{1cm}'), '2.845em');
  assert.equal(len('\\vspace{1cm}', '12pt'), '2.371em');
  assert.equal(len('\\vspace{12pt}', '11pt'), '1.096em');
  assert.equal(len('\\vspace{\\baselineskip}'), '1lh');
  assert.equal(len('\\vspace{0.1\\textwidth}'), '10cqw');
  assert.equal(len('a\\hspace{0.1\\textwidth}b'), '10%');
  assert.equal(len('a\\hspace{\\parindent}b'), '1.5em');
});

test('space: what the page sets from data-jb-* is a length and nothing else, even from a hostile deck', () => {
  for (const arg of ['1cm"><img src=x onerror=alert(1)>', '1em;color:red', 'calc(1px)', '1e3pt', 'var(--x)']) {
    const html = frameBody(`a\\hspace{${arg}}b\\vspace{${arg}}c\\rule{${arg}}{${arg}}`);
    assert.doesNotMatch(html, /<img|style=/i, arg);
    for (const m of html.matchAll(/data-jb-(?:vspace|hspace|width|height)="([^"]*)"/g)) assert.match(m[1], /^-?\d+(?:\.\d+)?(?:%|cqw|em|lh)$/, arg);
  }
});

test('a deck macro with arguments, then a backslash last in the text (typing \\foo\\bar) (#109)', () => {
  const html = renderDeck('---\nheader-includes: \\newcommand{\\foo}[1]{(#1)}\n---\n# F\n\nx \\foo\\');
  assert.match(slides(html)[0].body, /<p data-line="5">x \(\)\\<\/p>/);
});

const eqnos = (html) => [...html.matchAll(/class="(?:jb-eqno|tex-eqpad tex-eqno)">(?:<mtext>)?([^<]*)/g)].map((m) => m[1] || '-');

test('what a not-taken @if branch numbers, LaTeX never sees: the numbers after it go on from before it (#111)', () => {
  const doc = (body) => renderDeck(`---\ndocumentclass: article\n---\n\n${body}`);
  assert.deepEqual(eqnos(doc('@if handout\n@equation\na = b\n@end equation\n@end if\n\n@equation\nc = d\n@end equation\n')), ['(1)', '(1)']);
  const html = doc('@if handout\nskip[^a]\n\n@theorem\nT\n@end theorem\n@end if\n\nreal[^b]\n\n@theorem\nU\n@end theorem\n\n[^a]: A note\n[^b]: B note\n');
  assert.match(html, /<div class="jb-blocktitle">Theorem 1<\/div><div class="jb-blockbody"><p data-line="\d+">U/);
  assert.match(html, /real<sup class="jb-fnref"><a href="#([^"]+)">1<\/a><\/sup>/);
  // the skipped branch's note is not set; the real one is, as 1
  assert.doesNotMatch(html, /A note/);
  assert.match(html, /<sup class="jb-fnmark">1<\/sup> B note/);
  // and the taken branch numbers as ever
  assert.deepEqual(eqnos(doc('@ifnot handout\n@equation\na = b\n@end equation\n@end ifnot\n\n@equation\nc = d\n@end equation\n')), ['(1)', '(2)']);
});

test('align: its rows as texmath.js reads them, past comments, inner environments and a row starting with [ (#112, #110)', () => {
  const rows = (body) => eqnos(renderDeck(`# F\n\n\\begin{align}\n${body}\n\\end{align}\n`));
  assert.deepEqual(rows('a &= b \\\\ % see {x\nc &= d \\\\\ne &= f'), ['(1)', '(2)', '(3)']);
  assert.deepEqual(rows('a &= b \\\\ % \\\\ in a comment\nc &= d'), ['(1)', '(2)']);
  assert.deepEqual(rows('a &= 5\\% \\\\\nc &= d'), ['(1)', '(2)']);
  assert.deepEqual(rows('a &= \\begin{matrix}1\\\\2\\end{matrix} \\\\\nc &= d \\\\\ne &= f'), ['(1)', '(2)', '(3)']);
  // [x, y] is the row's, not a length of the \\ before it
  const html = renderDeck('# F\n\n\\begin{align}\na &= b \\\\\n[x, y] &= z\n\\end{align}\n');
  assert.match(html, /stretchy="false">\[<\/mo><mi[^>]*>x<\/mi>/);
  assert.deepEqual(eqnos(html), ['(1)', '(2)']);
});

test('\\column[t]{width} and @column[t]{width}: the position read, the width kept (#113)', () => {
  const raw = slides(renderDeck('# F\n\n\\begin{columns}[T]\n\\column[t]{0.4\\textwidth}\nA\n\\column{0.6\\textwidth}\nB\n\\end{columns}\n'))[0].body;
  assert.match(raw, /<div class="jb-column" data-jb-width="[\d.]+cqw"><p>A<\/p><\/div><div class="jb-column" data-jb-width="[\d.]+cqw"><p>B<\/p>/);
  const dir = slides(renderDeck('# F\n\n@columns\n@column[t]{0.4\\textwidth}\nA\n@column[b] 0.6\nB\n@end columns\n'))[0].body;
  assert.match(dir, /<div class="jb-column" data-jb-width="[\d.]+cqw" data-line="3"><p data-line="4">A<\/p>/);
  assert.match(dir, /<div class="jb-column" data-jb-width="[\d.]+cqw" data-line="5"><p data-line="6">B<\/p>/);
});

test('a not-taken @if branch has no overlays: the preview steps through no slide of it (#114)', () => {
  const body = slides(renderDeck('# F\n\n@if handout\n- a \\pause\n- \\only<2>{x} <+->\n@end if\n\n- b\n'))[0].body;
  const skipped = body.match(/<div class="jb-skipped">[\s\S]*?<\/div>/)[0];
  assert.match(skipped, /jb-pause-mark/);
  assert.doesNotMatch(skipped, /data-jb-(?:mode|ov)/);
  // the branch taken keeps them
  assert.match(slides(renderDeck('# F\n\n@ifnot handout\n- a \\pause\n@end ifnot\n'))[0].body, /data-jb-mode="pause"/);
});

// ---------------------------------------------------------------- #126

test('raw LaTeX nested deeper than a page shows is text, not a stack overflow (#126)', () => {
  const env = (body) => `# F\n\n\\begin{center}\n${body}\n\\end{center}\n`;
  for (const [open, close] of [['{', '}'], ['\\textbf{', '}'], ['{\\bfseries ', '}'], ['\\href{u}{', '}']]) {
    const html = renderDeck(env(open.repeat(20000) + 'x' + close.repeat(20000)));
    assert.match(html, /<div data-line="2" class="jb-center"><p>/, open);
  }
  // shallow groups are read as before
  assert.match(renderDeck(env('{a {\\bfseries b}}')), /<p>a <(?:b|strong)[^>]*>b<\/(?:b|strong)><\/p>/);
});

test('\\begin{column}…\\end{column}, beamer\'s environment form, makes columns too (#126)', () => {
  const html = renderDeck('# F\n\n\\begin{columns}\n\\begin{column}{0.5\\textwidth}\nA\n\\end{column}\n\\begin{column}[t]{0.3\\textwidth}\nB\n\\end{column}\n\\end{columns}\n');
  assert.match(html, /<div data-line="2" class="jb-columns"><div class="jb-column" data-jb-width="[\d.]+cqw"><p>A<\/p><\/div><div class="jb-column" data-jb-width="[\d.]+cqw"><p>B<\/p><\/div><\/div>/);
  assert.doesNotMatch(html, /jb-latex/);
});

test('raw LaTeX: unclosed \\( \\[ { [ and comments, long digit runs in lengths, all in linear time (#126)', () => {
  const env = (body) => `# F\n\n\\begin{center}\n${body}\n\\end{center}\n`;
  for (const [label, make] of [
    ['unclosed \\(', (n) => 'a\\( '.repeat(n)],
    ['unclosed \\[', (n) => 'a\\[ '.repeat(n)],
    ['unclosed {', (n) => '{'.repeat(n)],
    ['unclosed [', (n) => '\\textbf['.repeat(n)],
    ['comments in groups', (n) => '{%}'.repeat(n)],
    ['a length\'s digits', (n) => `\\vspace{${'1'.repeat(n)}x} \\hspace{${'1'.repeat(n)}}`],
    ['a column\'s width', (n) => `\\begin{columns}\\column{${'1'.repeat(n)}x}a\\end{columns}`],
  ]) {
    assertLinear(label, (n) => {
      const s = env(make(n));
      return () => renderDeck(s);
    }, { n: 6000 });
  }
});
