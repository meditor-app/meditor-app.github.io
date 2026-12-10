// src/latex.js: the files a LaTeX document includes (\input, \include, \subfile, \import …),
// read in place of the command, as the preview shows a main file of a repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderLatex, latexIncludes, joinTex, texCandidates } from '../src/latex.js';
import * as latex from '../src/latex.js';
import { renderJob, useLatex, splitBlocks, diffBlocks } from '../src/renderjob.js';

const TODAY = new Date(2026, 11, 10);
/** `main` (at `path`) rendered with `files`. */
const R = (main, files, path = 'main.tex') => renderLatex(main, { today: TODAY, files, path });
const doc = (body, pre = '', cls = 'article') => `\\documentclass{${cls}}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;
const text = (html) => html.replace(/<math\b[\s\S]*?<annotation[^>]*>([\s\S]*?)<\/annotation>[\s\S]*?<\/math>/g, '[$1]')
  .replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/[ \t\n]+/g, ' ').trim();
const headings = (html) => [...html.replace(/<\/span>/g, '</span> ').matchAll(/<h\d class="ltx-h[^"]*"[^>]*>([\s\S]*?)<\/h\d>/g)].map((m) => text(m[1]));
/** The top-level blocks: [data-line, data-file, data-file-line, text]. */
const blocks = (html) => splitBlocks(html).chunks.map((c) => {
  const open = c.match(/^\s*<[^>]*>/)[0];
  const at = (n) => open.match(new RegExp(` ${n}="([^"]*)"`))?.[1] ?? null;
  return [at('data-line'), at('data-file'), at('data-file-line'), text(c)];
});

// ---------------------------------------------------------------- paths

test('paths: joined as TeX joins them, never above the repository\'s root', () => {
  assert.equal(joinTex('docs', 'ch/a.tex'), 'docs/ch/a.tex');
  assert.equal(joinTex('docs', './ch/../ch/./a'), 'docs/ch/a');
  assert.equal(joinTex('docs/thesis', '../shared/macros'), 'docs/shared/macros');
  assert.equal(joinTex('', 'a'), 'a');
  assert.equal(joinTex('docs', '../a'), 'a');
  assert.equal(joinTex('docs', '../../a'), null); // above the root
  assert.equal(joinTex('', '../a'), null);
  assert.equal(joinTex('docs', '/etc/passwd'), null); // absolute: not the repository's
  assert.equal(joinTex('docs', '~/x'), null);
  assert.equal(joinTex('docs', 'C:/x'), null);
  assert.equal(joinTex('docs', 'ch//a'), 'docs/ch/a');
});

test('paths: .tex added to a name without it, kept on one with it; another extension tried both ways', () => {
  assert.deepEqual(texCandidates(['docs'], 'intro'), ['docs/intro.tex']);
  assert.deepEqual(texCandidates(['docs'], 'intro.tex'), ['docs/intro.tex']);
  assert.deepEqual(texCandidates(['docs'], 'intro.TEX'), ['docs/intro.TEX']);
  assert.deepEqual(texCandidates(['docs'], 'table.ltx'), ['docs/table.ltx.tex', 'docs/table.ltx']);
  assert.deepEqual(texCandidates(['docs/imp', 'docs'], 'x'), ['docs/imp/x.tex', 'docs/x.tex']);
  assert.deepEqual(texCandidates(['docs', 'docs'], 'x'), ['docs/x.tex']);
  assert.deepEqual(texCandidates(['docs'], '../../x'), []);
});

test('\\input and \\include: from the main file\'s directory, whatever file the command is in', () => {
  const files = {
    'docs/ch/a.tex': 'A here. \\input{ch/b}\n', // (ch/b from docs/, as TeX finds it: not docs/ch/ch/b)
    'docs/ch/b.tex': 'B here.\n',
    'docs/ch/ch/b.tex': 'wrong B.\n',
  };
  const html = R(doc('\\input{ch/a}'), files, 'docs/main.tex');
  assert.match(text(html), /A here\. B here\./);
  assert.doesNotMatch(html, /wrong/);
  // a file at the root, its \input's from the root
  assert.match(text(R(doc('\\input{x}'), { 'x.tex': 'root x' }, 'main.tex')), /root x/);
  // ../ out of the main file's directory, within the repository
  assert.match(text(R(doc('\\input{../shared/defs}'), { 'shared/defs.tex': 'shared text' }, 'docs/main.tex')), /shared text/);
  // above the root: not read, and said so
  const out = R(doc('\\input{../../etc/passwd}'), {}, 'docs/main.tex');
  assert.match(out, /class="ltx-input ltx-missing"[^>]*>\\input\{\.\.\/\.\.\/etc\/passwd\} <span class="ltx-inputwhy">outside the repository/);
  assert.deepEqual(latexIncludes(doc('\\input{../../etc/passwd}\\input{/etc/passwd}'), { files: {}, path: 'docs/main.tex' }).needs, []);
});

test('\\import and \\subimport: the import\'s directory, and \\input\'s within it from there first', () => {
  const files = {
    'docs/parts/p1/main.tex': 'P1 \\input{fig} \\subimport{sec/}{s}\n',
    'docs/parts/p1/fig.tex': 'fig of p1.\n',
    'docs/fig.tex': 'fig of main.\n',
    'docs/parts/p1/sec/s.tex': 'S of p1. \\input{only}\n',
    'docs/parts/p1/sec/only.tex': null, // (within a \\subimport: its directory first)
    'docs/only.tex': 'only in the main directory.\n',
  };
  const html = R(doc('\\import{parts/p1/}{main}\n\\input{fig}'), files, 'docs/main.tex');
  assert.equal(text(html), 'P1 fig of p1. S of p1. only in the main directory. fig of main.');
  // its needs: the import's directory first
  assert.deepEqual(latexIncludes(doc('\\import{parts/p1/}{main}'), { files: { 'docs/parts/p1/main.tex': '\\input{fig}' }, path: 'docs/main.tex' }).needs,
    ['docs/parts/p1/fig.tex', 'docs/fig.tex']);
  // \subimport* and the -from forms
  assert.match(text(R(doc('\\subimport*{a/}{b}'), { 'a/b.tex': 'ab' })), /ab/);
  assert.match(text(R(doc('\\inputfrom{a}{b}'), { 'a/b.tex': 'from ab' })), /from ab/);
});

test('TeX\'s own \\input file, without braces', () => {
  const html = R(doc('Before \\input chapter after.'), { 'chapter.tex': 'CHAPTER' });
  assert.match(text(html), /Before CHAPTER after\./);
  assert.match(text(R(doc('\\input macros.tex\nNext'), { 'macros.tex': 'M' })), /M Next/);
});

// ---------------------------------------------------------------- what is read

test('recursive: an included file includes others, in order', () => {
  const files = { 'a.tex': 'one \\input{b} four\n', 'b.tex': 'two \\input{c}\n', 'c.tex': 'three\n' };
  assert.equal(text(R(doc('\\input{a} five'), files)), 'one two three four five');
  assert.deepEqual(latexIncludes(doc('\\input{a} five'), { files, path: 'main.tex' }), { needs: [], used: ['a.tex', 'b.tex', 'c.tex'] });
  // the same file twice is read twice
  assert.equal(text(R(doc('\\input{c} and \\input{c}'), files)), 'three and three');
});

test('a cycle, or files nested too deep, is a marked box, never a hang', () => {
  const cyc = R(doc('\\input{a}'), { 'a.tex': 'in a \\input{b}\n', 'b.tex': 'in b \\input{a}\n' });
  assert.match(text(cyc), /in a in b \\input\{a\} a\.tex includes itself/);
  assert.match(cyc, /class="ltx-input ltx-inputerror"/);
  // the main file itself
  const self = R(doc('\\input{main}'), { 'main.tex': doc('\\input{main}') });
  assert.match(self, /ltx-inputerror[\s\S]*main\.tex includes itself/);
  // a chain of 20: 16 read, then a box
  const files = {};
  for (let k = 0; k < 20; k++) files[`f${k}.tex`] = `[${k}] \\input{f${k + 1}}\n`;
  const deep = R(doc('\\input{f0}'), files);
  assert.match(text(deep), /\[15\] \\input\{f16\} nested more than 16 files deep/);
  assert.doesNotMatch(text(deep), /\[16\]/);
  // a file that includes another twice, and so on: capped, quickly
  const twice = {};
  for (let k = 0; k < 16; k++) twice[`t${k}.tex`] = `\\input{t${k + 1}}\\input{t${k + 1}}\n`;
  twice['t16.tex'] = 'x\n';
  const t0 = performance.now();
  const many = R(doc('\\input{t0}'), twice);
  assert.ok(performance.now() - t0 < 5000, 'too slow');
  assert.match(many, /too much included/);
});

test('loading, missing, not readable: a box each in the command\'s place, with its line', () => {
  const html = R(doc('\\input{a}\n\\include{b}\n\\input{c}'), { 'b.tex': null, 'c.tex': false });
  const bl = blocks(html);
  assert.deepEqual(bl.map((b) => [b[0], b[3]]), [
    ['3', 'loading a.tex…'],
    ['4', '\\include{b} not found'],
    ['5', '\\input{c} could not be read'],
  ]);
  assert.match(html, /<div class="ltx-input ltx-loading" data-line="3" title="a\.tex: being read from the repository">/);
  assert.match(html, /<div class="ltx-input ltx-missing" data-line="4" title="b\.tex: no such file in the repository">\\include\{b\}/);
  assert.match(html, /<div class="ltx-input ltx-missing" data-line="5"[^>]*><a href="c\.tex">\\input\{c\}<\/a>/);
  // what it needs: the one not known (not those known to be missing)
  assert.deepEqual(latexIncludes(doc('\\input{a}\n\\include{b}\n\\input{c}'), { files: { 'b.tex': null, 'c.tex': false }, path: 'main.tex' }), { needs: ['a.tex'], used: [] });
  // without files at all (a file on this computer): links, as before
  assert.match(renderLatex(doc('\\input{a}')), /<div class="ltx-input" data-line="3" title="a\.tex: not read here; open it to see it"><a href="a\.tex">/);
});

test('needs are found step by step: what an included file includes is known once it is read', () => {
  const all = { 'docs/a.tex': '\\input{b}', 'docs/b.tex': '\\include{c}', 'docs/c.tex': 'end' };
  const main = doc('\\input{a}');
  const files = {};
  const rounds = [];
  for (let k = 0; k < 10; k++) {
    const { needs } = latexIncludes(main, { files, path: 'docs/main.tex' });
    if (!needs.length) break;
    rounds.push(needs);
    for (const p of needs) files[p] = all[p] ?? null;
  }
  assert.deepEqual(rounds, [['docs/a.tex'], ['docs/b.tex'], ['docs/c.tex']]);
  // an extension of its own: the name with .tex first, then as it is
  assert.deepEqual(latexIncludes(doc('\\input{t.ltx}'), { files: {}, path: 'main.tex' }).needs, ['t.ltx.tex', 't.ltx']);
  assert.deepEqual(latexIncludes(doc('\\input{t.ltx}'), { files: { 't.ltx.tex': null }, path: 'main.tex' }).needs, ['t.ltx']);
  assert.equal(text(R(doc('\\input{t.ltx}'), { 't.ltx.tex': null, 't.ltx': 'LTX' })), 'LTX');
  // a Map does as well as an object
  assert.match(text(renderLatex(main, { files: new Map(Object.entries(all)), path: 'docs/main.tex' })), /end/);
});

test('not read where TeX would not: a comment, verbatim text, a name a macro makes that is unknown', () => {
  const files = { 'a.tex': 'AAA' };
  assert.doesNotMatch(text(R(doc('% \\input{a}\nx'), files)), /AAA/);
  assert.doesNotMatch(text(R(doc('\\begin{verbatim}\n\\input{a}\n\\end{verbatim}'), files)), /AAA/);
  assert.match(R(doc('\\verb|\\input{a}|'), files), /<code class="ltx-code">\\input\{a\}<\/code>/);
  // a macro in the name, expanded
  assert.match(text(R(doc('\\input{\\dir/a}', '\\newcommand{\\dir}{sub}'), { 'sub/a.tex': 'SUB' })), /SUB/);
  // \input redefined by the document: its definition
  assert.match(text(R(doc('\\input{a}', '\\renewcommand{\\input}[1]{IN #1}'), files)), /IN a/);
});

test('\\includeonly: the \\include\'s not listed contribute nothing (and are not read); \\input is not affected', () => {
  const files = { 'ch/one.tex': '\\section{One}', 'ch/two.tex': '\\section{Two}', 'ch/three.tex': '\\section{Three}', 'pre.tex': '\\section{Pre}' };
  const main = doc('\\input{pre}\n\\include{ch/one}\n\\include{ch/two}\n\\include{ch/three}', '\\includeonly{ch/one, ch/three}');
  const html = R(main, files);
  assert.deepEqual(headings(html), ['1 Pre', '2 One', '3 Three']);
  assert.match(html, /<div class="ltx-input ltx-excluded" data-line="5"[^>]*><a href="ch\/two\.tex">\\include\{ch\/two\}<\/a> <span class="ltx-inputwhy">left out by \\includeonly/);
  assert.deepEqual(latexIncludes(main, { files: {}, path: 'main.tex' }).needs, ['pre.tex', 'ch/one.tex', 'ch/three.tex']);
  // with .tex in the list, from a directory
  assert.deepEqual(headings(R(doc('\\include{ch/two}\\include{ch/one}', '\\includeonly{ch/two.tex}'), files, 'main.tex')), ['1 Two']);
});

test('\\subfile: the body of the subfile\'s document, its own lines', () => {
  const sub = '\\documentclass[../main.tex]{subfiles}\n\\usepackage{foo}\n\\newcommand{\\sub}{SUBMACRO}\n\\begin{document}\n\\section{Sub}\nIn the subfile. \\sub\n\\end{document}\nafter its end\n';
  const html = R(doc('\\subfile{parts/sub}'), { 'parts/sub.tex': sub });
  assert.deepEqual(headings(html), ['1 Sub']);
  assert.doesNotMatch(html, /usepackage|foo|after its end/);
  // (its preamble is the subfile's alone, as the subfiles package reads it in the main file)
  assert.match(text(html), /In the subfile\. \\sub/);
  const bl = blocks(html);
  assert.deepEqual(bl[0].slice(0, 3), ['3', 'parts/sub.tex', '4']);
  assert.deepEqual(bl[1].slice(0, 3), ['3', 'parts/sub.tex', '5']);
  // a \begin{document} in a comment is not it
  assert.match(text(R(doc('\\subfile{s}'), { 's.tex': '% \\begin{document}\nall of it\n' })), /all of it/);
});

// ---------------------------------------------------------------- one document

test('numbering, labels, references, the contents, footnotes and the bibliography run through all the files', () => {
  const files = {
    'chapters/intro.tex': '\\chapter{Intro}\\label{ch:intro}\nSee Chapter~\\ref{ch:method} and~\\eqref{eq:m}.\\footnote{First.}\n\\begin{equation}\\label{eq:i} a \\end{equation}\n',
    'chapters/method.tex': '\\chapter{Method}\\label{ch:method}\n\\section{Setup}\\label{sec:setup}\n\\begin{equation}\\label{eq:m} b \\end{equation}\n'
      + '\\begin{figure}\\caption{Fig.}\\label{fig:m}\\end{figure}\nAs in~\\cite{knuth}.\\footnote{Second.}\n\\input{chapters/nested}',
    'chapters/nested.tex': '\\begin{theorem}\\label{thm:n} T \\end{theorem}\n',
    'back/biblio.tex': '\\begin{thebibliography}{9}\\bibitem{knuth} D. Knuth.\\end{thebibliography}\n',
  };
  const main = doc('\\tableofcontents\n\\input{chapters/intro}\n\\include{chapters/method}\n\\chapter{End}\nSee \\ref{sec:setup}, \\ref{fig:m}, \\ref{thm:n}, \\ref{eq:i}.\n\\input{back/biblio}',
    '\\newtheorem{theorem}{Theorem}[chapter]', 'report');
  const html = R(main, files, 'thesis.tex');
  assert.deepEqual(headings(html), ['Chapter 1 Intro', 'Chapter 2 Method', '2.1 Setup', 'Chapter 3 End', 'Bibliography']);
  // the contents: every file's headings
  assert.match(text(html.match(/<div class="ltx-toc"[\s\S]*?<\/div><\/div>|<div class="ltx-toc"[\s\S]*?<\/ul>/)[0]), /Contents1Intro2Method2\.1Setup3End/);
  // references back and forth between files
  assert.match(text(html), /See Chapter.2 and.\(2\.1\)\.1/);
  assert.match(text(html), /See 2\.1, 2\.1, 2\.1, 1\.1\./);
  assert.match(html, /<span class="ltx-eqno">\(2\.1\)<\/span>/);
  assert.match(text(html), /Figure 2\.1: Fig\./);
  assert.match(text(html), /Theorem 2\.1/);
  // a citation of an item in another file
  assert.match(text(html), /As in.\[1\]\./);
  // footnotes, numbered on through the files (by chapter, in a report: each chapter's first is 1)
  assert.match(text(html), /1First\. ↩ Chapter 2Method[\s\S]*1Second\. ↩ Chapter 3End/);
  assert.doesNotMatch(html, /ltx-undef/);
});

test('macros: the main preamble\'s apply in included files, an included file\'s afterwards', () => {
  const files = { 'defs.tex': '\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\name}{Defined in defs}\n', 'ch.tex': 'Chapter uses \\main{} and \\name. \\newcommand{\\late}{LATE}\n' };
  const html = R(doc('\\input{ch}\nThen \\late.', '\\input{defs}\n\\newcommand{\\main}{MAIN}'), files);
  assert.match(text(html), /Chapter uses MAIN and Defined in defs\. Then LATE\./);
});

test('source lines: an included file\'s blocks name the \\input\'s line, and their own file and line', () => {
  const files = { 'docs/ch/a.tex': 'First para of a.\n\n\\section{In A}\\label{a}\nSecond para.\n\\input{ch/b}\n', 'docs/ch/b.tex': '\n\nBs para.\n' };
  const main = '\\documentclass{article}\n\\begin{document}\nMain before.\n\n\\input{ch/a}\n\nMain after.\n\\end{document}\n';
  const bl = blocks(R(main, files, 'docs/main.tex'));
  assert.deepEqual(bl, [
    ['2', null, null, 'Main before.'],
    ['4', 'docs/ch/a.tex', '0', 'First para of a.'],
    ['4', 'docs/ch/a.tex', '2', '1In A'],
    ['4', 'docs/ch/a.tex', '3', 'Second para.'], // (b.tex begins with a blank line)
    ['4', 'docs/ch/b.tex', '2', 'Bs para.'],
    ['6', null, null, 'Main after.'],
  ]);
  // nested: the main file's line still, and the nested file's own
  const nested = blocks(R(main, { ...files, 'docs/ch/a.tex': '\\input{ch/b}\n\nA after b.\n' }, 'docs/main.tex'));
  assert.deepEqual(nested.slice(1, 3), [['4', 'docs/ch/b.tex', '2', 'Bs para.'], ['4', 'docs/ch/a.tex', '2', 'A after b.']]);
  // the main file's lines after an include are its own, however long the file included
  const long = { 'docs/ch/a.tex': 'x\n'.repeat(50) };
  assert.deepEqual(blocks(R(main, long, 'docs/main.tex')).at(-1), ['6', null, null, 'Main after.']);
  // inside a block (a list's items), the same
  const list = R(doc('\\begin{itemize}\n\\input{items}\n\\end{itemize}'), { 'items.tex': '\\item one\n\\item two\n' });
  assert.match(list, /<li data-line="4" data-file="items\.tex" data-file-line="1">/);
});

test('a file name with HTML in it stays text', () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const html = R(doc(`\\input{${evil}}\\include{a<b>}`), { [`${evil}.tex`]: 'inlined <script>x</script>', 'a<b>.tex': null });
  assert.doesNotMatch(html, /<img|<script|<b>/);
  assert.match(html, /data-file="&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;\.tex"/);
  assert.match(html, /inlined &lt;script&gt;x&lt;\/script&gt;/);
  const loading = R(doc(`\\input{${evil}}`), {});
  assert.doesNotMatch(loading, /<img/);
  assert.match(loading, /loading &quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;\.tex…/);
  // a name that reads as a scheme is a path in a link
  const js = R(doc('\\include{javascript:alert(1)}', '\\includeonly{x}'), {});
  assert.match(js, /href="\.\/javascript:alert\(1\)\.tex"/);
});

// ---------------------------------------------------------------- the job

test('the render job carries the files, and says what it read and needs; a change in one is a change of blocks', () => {
  useLatex(latex);
  const main = doc('Main.\n\n\\input{a}\n\nEnd.');
  const one = renderJob({ kind: 'latex', text: main, doc: 'latex x', files: {}, path: 'main.tex' });
  assert.deepEqual(one.includes, { needs: ['a.tex'], used: [] });
  const two = renderJob({ kind: 'latex', text: main, doc: 'latex x', files: { 'a.tex': 'Chapter A.' }, path: 'main.tex' });
  assert.deepEqual(two.includes, { needs: [], used: ['a.tex'] });
  assert.match(two.html, /Chapter A\./);
  const three = renderJob({ kind: 'latex', text: main, doc: 'latex x', files: { 'a.tex': 'Chapter A, edited.' }, path: 'main.tex' });
  const d = diffBlocks(two.blocks.keys, three.blocks.keys);
  assert.deepEqual(d, { start: 1, oldEnd: 2, newEnd: 2 });
  // without files, none of it
  assert.equal(renderJob({ kind: 'latex', text: main }).includes, undefined);
});
