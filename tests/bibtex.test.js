// src/bibtex.js (BibTeX's .bib files, and the bibliography BibTeX makes of them) and its use in
// src/latex.js: \bibliography's .bib files read like included files, citations and the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBib, readBibs, parseNames, initials, texToText, bibStyle, sentenceCase, bibliographyTex } from '../src/bibtex.js';
import { renderLatex, latexIncludes } from '../src/latex.js';

const TODAY = new Date(2026, 11, 10);
const R = (main, files, path = 'main.tex') => renderLatex(main, { today: TODAY, files, path });
const doc = (body, pre = '', cls = 'article') => `\\documentclass{${cls}}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;
const text = (html) => html.replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/[ \t\n]+/g, ' ').trim();
/** The bibliography's entries: [label, text]. */
const entries = (html) => [...html.matchAll(/<div class="ltx-bibitem[^"]*" id="[^"]*"[^>]*>(?:<span class="ltx-biblabel">\[([^\]]*)\]<\/span>)?<div class="ltx-bibbody">([\s\S]*?)<\/div><\/div>/g)]
  .map((m) => [m[1] ?? '', text(m[2])]);
/** The citations' texts. */
const cites = (html) => [...html.matchAll(/<span class="ltx-citation">([\s\S]*?)<\/span>(?=[^<]*(?:<(?!\/span)|$))/g)].map((m) => text(m[1]));

const BIB = String.raw`
% a comment line, ignored { with a stray brace
@string{ tacas = "Tools and Algorithms for the Construction and Analysis of Systems" }
@String(lncs = {LNCS})
@preamble{ "\newcommand{\noop}[1]{}" }
@comment{ @article{commented, title = {never}} }

@article{lengal21,
  author    = {Leng{\'a}l, Ond{\v{r}}ej and Rogalewicz, Adam and Tom{\'a}{\v s} Vojnar},
  title     = {Efficient {SMT} Solving for {S}tring {C}onstraints},
  journal   = {Formal Methods in System Design},
  volume    = 58, number = "1--2", pages = {12-34},
  year      = 2021, month = jun,
  doi       = {10.1007/s10703-021-00123-4},
}
@InProceedings{abdulla19,
  author = "Parosh Aziz Abdulla and {Mohamed Faouzi} Atig and Ludwig van Beethoven and others",
  title = "Chain-Free String Constraints",
  booktitle = tacas # " (" # lncs # ")",
  pages = {277--293}, publisher = {Springer}, year = {2019},
  url = {https://example.org/chain%20free},
}
@book{knuth84, author = {Donald E. Knuth}, title = {The {\TeX}book}, publisher = {Addison-Wesley}, year = 1984}
@phdthesis{holik11, author = {Hol{\'\i}k, Luk{\'a}{\v s}}, title = {Simulations and Antichains}, school = {Brno University of Technology}, year = {2011}}
@techreport{tr, author = {Jean-Pierre Dupont and Anna-Maria de la Cruz}, title = {A Report}, institution = {INRIA}, number = {42}, year = {2020}}
@misc{web, title = {A Web Page}, howpublished = {Online}, url = {https://example.org/page}, year = {2022}}
@proceedings{proc, title = {Proceedings of the Big Conference}, editor = {Ada Lovelace}, publisher = {ACM}, year = {2018}}
@inproceedings{child, author = {Grace Hopper}, title = {Compilers}, crossref = {proc}, pages = {1--10}}
@unpublished{draft, author = {Alan Turing}, title = {On a Draft}, note = {Manuscript}, year = {1950}}
@online{site, author = {{The Rust Team}}, title = {Rust}, url = {https://www.rust-lang.org}, urldate = {2024-01-01}, year = {2024}}
`;

// ---------------------------------------------------------------- reading

test('a .bib: entries, @string macros and # concatenation, {…} and "…", numbers, months; @preamble and @comment skipped', () => {
  const db = parseBib(BIB);
  assert.deepEqual([...db.keys()], ['lengal21', 'abdulla19', 'knuth84', 'holik11', 'tr', 'web', 'proc', 'child', 'draft', 'site']);
  const l = db.get('lengal21');
  assert.equal(l.type, 'article');
  assert.equal(l.fields.volume, '58');
  assert.equal(l.fields.number, '1--2');
  assert.equal(l.fields.month, 'June');
  assert.equal(l.fields.title, 'Efficient {SMT} Solving for {S}tring {C}onstraints');
  assert.equal(db.get('abdulla19').type, 'inproceedings');
  assert.equal(db.get('abdulla19').fields.booktitle, 'Tools and Algorithms for the Construction and Analysis of Systems (LNCS)');
  assert.equal(db.get('knuth84').fields.title, 'The {\\TeX}book');
  assert.ok(!db.has('commented'));
});

test('a .bib: nested braces, quotes holding braces, ( ) delimiters, a field\'s case, the first of a key kept', () => {
  const db = parseBib(String.raw`@Article(a, Title = "A {"}quoted{"} {{deeply} nested} title", AUTHOR = {X}) @misc{a, title = {second}}`);
  assert.equal(db.size, 1);
  assert.equal(db.get('a').fields.title, 'A {"}quoted{"} {{deeply} nested} title');
  assert.equal(db.get('a').fields.author, 'X');
});

test('a .bib: malformed entries skipped, the rest read', () => {
  const db = parseBib(String.raw`
@article{bad1, title = {never closed
@article{ok1, title = {One}}
@article{bad2 title = {no comma}}
@article{ok2, title = {Two}, year = 2020}
@article{bad3, title = }
@article{ok3, title = "Three"}
@{nokind, title = {x}}
@article{bad4, title = "unclosed}
@article{ok4, title = {Four}}`);
  // (a group never closed is given up at once: the next entry is read)
  assert.deepEqual([...db.keys()], ['ok1', 'ok2', 'ok3', 'ok4']);
  assert.ok(!db.has('bad2') && !db.has('bad3'));
});

test('a .bib: linear, never a hang (1 MB, and adversarial texts)', () => {
  const one = String.raw`@inproceedings{key%N, author = {Leng{\'a}l, Ond{\v r}ej and Vojnar, Tom{\'a}{\v s}}, title = {A {Title} Number %N}, booktitle = {Proc.}, year = 2021, pages = {1--10}, doi = {10.1/%N}}` + '\n';
  const big = Array.from({ length: 8000 }, (_, k) => one.replace(/%N/g, k)).join('');
  assert.ok(big.length > 1e6);
  let t = Date.now();
  const db = parseBib(big);
  assert.equal(db.size, 8000);
  const r = bibliographyTex([big], { cited: [], all: true, style: bibStyle('plain') });
  assert.equal(r.meta.size, 8000);
  assert.ok(Date.now() - t < 4000, `${Date.now() - t} ms`);
  for (const evil of ['@a{k, t = {'.repeat(100000), '@a{k, t = "'.repeat(100000), '{'.repeat(300000) + '@a{k,t={x}}', '@'.repeat(500000),
    '@a{k, t = x # '.repeat(100000), `@a{k, ${'f = {x}, '.repeat(100000)}}`, '@string{a = a # a}'.repeat(30) + '@x{k, t = a}', '}'.repeat(300000) + '@a{k,t={x}}']) {
    t = Date.now();
    parseBib(evil);
    assert.ok(Date.now() - t < 2000, `${evil.slice(0, 20)}: ${Date.now() - t} ms`);
  }
  assert.ok(parseBib('}'.repeat(1000) + '@a{k,t={x}}').has('k'));
});

test('crossref: the parent\'s fields inherited, its title as the booktitle', () => {
  const db = readBibs([BIB]);
  const c = db.get('child');
  assert.equal(c.fields.booktitle, 'Proceedings of the Big Conference');
  assert.equal(c.fields.publisher, 'ACM');
  assert.equal(c.fields.year, '2018');
  assert.equal(c.fields.editor, 'Ada Lovelace');
  assert.equal(c.fields.pages, '1--10');
});

// ---------------------------------------------------------------- names, TeX

test('names: "Last, First", "First von Last", "von Last, Jr, First", {protected}, others', () => {
  const n = parseNames(String.raw`Leng{\'a}l, Ond{\v{r}}ej and Ludwig van Beethoven and de la Cruz, Jr., Anna and {Barnes and Noble} and Jean-Pierre Dupont and others`);
  assert.deepEqual(n.map((x) => [x.first, x.von, x.last, x.jr, !!x.others]), [
    [String.raw`Ond{\v{r}}ej`, '', String.raw`Leng{\'a}l`, '', false],
    ['Ludwig', 'van', 'Beethoven', '', false],
    ['Anna', 'de la', 'Cruz', 'Jr.', false],
    ['', '', '{Barnes and Noble}', '', false],
    ['Jean-Pierre', '', 'Dupont', '', false],
    ['', '', '', '', true],
  ]);
  assert.deepEqual(parseNames('Donald E. Knuth').map((x) => [x.first, x.last]), [['Donald E.', 'Knuth']]);
  assert.deepEqual(parseNames(String.raw`{\"O}zt{\"u}rk, Ali`).map((x) => x.last), [String.raw`{\"O}zt{\"u}rk`]);
});

test('initials and TeX as text: accents composed, symbols, braces out', () => {
  assert.equal(initials('Ondřej'), 'O.');
  assert.equal(initials('Jean-Pierre'), 'J.-P.');
  assert.equal(initials('Donald E.'), 'D.~E.');
  assert.equal(initials(String.raw`{\v S}imon`), String.raw`{\v S}.`);
  assert.equal(initials(String.raw`\v{S}imon`), String.raw`\v{S}.`);
  assert.equal(texToText(String.raw`Ond{\v{r}}ej Leng{\'a}l, {\"O}zt{\"u}rk, Stra{\ss}e, Hol{\'\i}k, \AA{}ngstr\"om`), 'Ondřej Lengál, Öztürk, Straße, Holík, Ångström');
});

test('titles: lower-cased as plain.bst does, {protected} words and commands kept', () => {
  assert.equal(sentenceCase(String.raw`Efficient {SMT} Solving: A New {H}ope in \LaTeX`), String.raw`Efficient {SMT} solving: A new {H}ope in \LaTeX`);
});

// ---------------------------------------------------------------- styles

const CITED = ['lengal21', 'knuth84', 'abdulla19'];
const make = (style, cited = CITED, all = false) => bibliographyTex([BIB], { cited, all, style: bibStyle(style) });
const labels = (r) => [...r.tex.matchAll(/\\bibitem\[([^\]]*)\]\{([^}]*)\}/g)].map((m) => `${m[1]}:${m[2]}`);

test('styles: plain and abbrv sorted by author, unsrt and ieeetr as cited, alpha with its labels', () => {
  assert.deepEqual(labels(make('plain')), ['1:abdulla19', '2:knuth84', '3:lengal21']);
  assert.deepEqual(labels(make('abbrv')), ['1:abdulla19', '2:knuth84', '3:lengal21']);
  assert.deepEqual(labels(make('splncs04')), ['1:abdulla19', '2:knuth84', '3:lengal21']);
  assert.deepEqual(labels(make('unsrt')), ['1:lengal21', '2:knuth84', '3:abdulla19']);
  assert.deepEqual(labels(make('ieeetr')), ['1:lengal21', '2:knuth84', '3:abdulla19']);
  assert.deepEqual(labels(make('alpha')), ['AAv+19:abdulla19', 'Knu84:knuth84', 'LRV21:lengal21']);
  assert.deepEqual(labels(make('plainnat')), [':abdulla19', ':knuth84', ':lengal21']);
  // two of the same label: a and b
  const two = bibliographyTex(['@misc{a, author={A. Smith}, year=2020, title={B}} @misc{b, author={A. Smith}, year=2020, title={A}}'], { cited: ['a', 'b'], style: bibStyle('alpha') });
  assert.deepEqual(labels(two), ['Smi20a:b', 'Smi20b:a']);
  assert.deepEqual(bibStyle('', { biblatex: 'style=authoryear,backend=biber' }).labels, 'authoryear');
  assert.deepEqual(bibStyle('', { biblatex: 'sorting=none' }).order, 'cited');
  assert.deepEqual(bibStyle('plainnat', { natbib: 'numbers,sort' }).labels, 'numeric');
});

test('entries: plain\'s fields in order (full names), abbrv\'s initials, splncs04\'s "Last, F."; DOI and URL as links', () => {
  const plain = make('plain', ['lengal21', 'abdulla19', 'knuth84', 'holik11', 'tr', 'web', 'child', 'draft', 'site']).tex;
  const line = (key, tex) => tex.split('\n').find((l) => l.includes(`]{${key}}`));
  assert.equal(line('lengal21', plain), String.raw`\bibitem[6]{lengal21} Ond{\v{r}}ej Leng{\'a}l, Adam Rogalewicz, and Tom{\'a}{\v s} Vojnar. Efficient {SMT} solving for {S}tring {C}onstraints. \emph{Formal Methods in System Design}, 58(1--2):12--34, June 2021. \url{https://doi.org/10.1007/s10703-021-00123-4}.`);
  assert.equal(line('abdulla19', plain), String.raw`\bibitem[1]{abdulla19} Parosh Aziz Abdulla, {Mohamed Faouzi} Atig, Ludwig van Beethoven, et~al. Chain-free string constraints. In \emph{Tools and Algorithms for the Construction and Analysis of Systems (LNCS)}, pages 277--293. Springer, 2019. \url{https://example.org/chain%20free}.`);
  assert.equal(line('knuth84', plain), String.raw`\bibitem[5]{knuth84} Donald E. Knuth. \emph{The {\TeX}book}. Addison-Wesley, 2019.`.replace('2019', '1984'));
  assert.match(line('holik11', plain), /\\emph\{Simulations and Antichains\}\. PhD thesis, Brno University of Technology, 2011\.$/);
  assert.match(line('tr', plain), /Technical Report 42, INRIA, 2020\.$/);
  assert.match(line('child', plain), /Grace Hopper\. Compilers\. In Ada Lovelace, editor, \\emph\{Proceedings of the Big Conference\}, pages 1--10\. ACM, 2018\.$/);
  assert.match(line('draft', plain), /Alan Turing\. On a draft\. 1950\. Manuscript\.$/);
  assert.match(line('site', plain), /\{The Rust Team\}\. Rust\. 2024\. \\url\{https:\/\/www\.rust-lang\.org\} \(accessed 2024-01-01\)\.$/);
  const abbrv = make('abbrv', ['lengal21', 'tr']).tex;
  assert.match(line('lengal21', abbrv), /\} O\. Leng\{\\'a\}l, A\. Rogalewicz, and T\. Vojnar\. /);
  assert.match(line('tr', abbrv), /\} J\.-P\. Dupont and A\.-M\. de la Cruz\. /);
  const lncs = make('splncs04', ['lengal21']).tex;
  assert.match(line('lengal21', lncs), /\} Leng\{\\'a\}l, O\., Rogalewicz, A\., Vojnar, T\. Efficient \{SMT\} Solving/);
});

// ---------------------------------------------------------------- in a document

const MAIN = (body, pre = '', style = 'plain') => doc(`${body}\n\\bibliographystyle{${style}}\n\\bibliography{refs}`, pre);

test('\\bibliography: its .bib asked for (from the main file\'s directory, .bib added), and the .bbl as a package', () => {
  assert.deepEqual(latexIncludes(MAIN('\\cite{x}'), { path: 'docs/main.tex', files: {} }), { needs: ['docs/refs.bib'], used: [], packages: ['docs/main.bbl'] });
  assert.deepEqual(latexIncludes(MAIN('\\cite{x}'), { path: 'docs/main.tex', files: { 'docs/refs.bib': BIB } }), { needs: [], used: ['docs/refs.bib'], packages: ['docs/main.bbl'] });
  // a subdirectory; several; biblatex's \addbibresource (its name as it is)
  assert.deepEqual(latexIncludes(doc('x\\bibliography{bib/a,../b.bib}'), { path: 'docs/main.tex', files: {} }).needs, ['docs/bib/a.bib', 'b.bib']);
  assert.deepEqual(latexIncludes(doc('\\printbibliography', '\\usepackage{biblatex}\\addbibresource[label=x]{refs.bib}\\addbibresource{https://x.org/r.bib}'), { path: 'main.tex', files: {} }),
    { needs: ['refs.bib'], used: [], packages: [] });
  // never above the repository's root
  assert.deepEqual(latexIncludes(doc('\\bibliography{../../x}'), { path: 'docs/main.tex', files: {} }).needs, []);
});

test('citations: numbers in the list\'s order, linked to their entries, the entry\'s full text as the tooltip', () => {
  const html = R(MAIN('See \\cite{lengal21}, \\cite[p.~3]{knuth84,lengal21} and \\cite{nope}.'), { 'refs.bib': BIB });
  assert.deepEqual(entries(html).map((e) => e[0]), ['1', '2']);
  assert.equal(entries(html)[0][1], 'Donald E. Knuth. The TeXbook. Addison-Wesley, 1984.');
  assert.match(entries(html)[1][1], /^Ondřej Lengál, Adam Rogalewicz, and Tomáš Vojnar\. Efficient SMT solving for String Constraints\. Formal Methods in System Design, 58\(1–2\):12–34, June 2021\. https:\/\/doi\.org\/10\.1007\/s10703-021-00123-4\.$/);
  assert.match(html, /<a class="ltx-cite" href="#ltx-bib-lengal21" title="Ondřej Lengál, Adam Rogalewicz, and Tomáš Vojnar\. Efficient SMT solving for String Constraints\.[^"]*">2<\/a>/);
  assert.match(html, /<div class="ltx-bibitem" id="user-content-ltx-bib-lengal21"/);
  assert.match(html, /<a href="https:\/\/doi\.org\/10\.1007\/s10703-021-00123-4">/);
  assert.match(text(html), /See \[2\], \[1, 2, p\.\u00a03\] and \[\?\]\./);
  assert.match(html, /<span class="ltx-undef" title="citation “nope” not found in the bibliography">\?<\/span>/);
  // only what is cited is listed; the files it comes from, a link that opens it
  assert.equal(entries(html).length, 2);
  assert.match(html, /<p class="ltx-bibsrc">From <a class="ltx-bibfile" href="refs\.bib" title="open refs\.bib">refs\.bib<\/a>\. <span class="ltx-bibmissing">Not found: <span class="ltx-tt">nope<\/span><\/span><\/p>/);
});

test('citations: \\nocite{*} lists all, \\nocite{k} adds k; a key\'s case does not matter', () => {
  assert.equal(entries(R(MAIN('\\nocite{*}'), { 'refs.bib': BIB })).length, 10);
  assert.equal(entries(R(MAIN('x', '\\nocite{*}'), { 'refs.bib': BIB })).length, 10); // (in the preamble)
  const html = R(MAIN('\\cite{KNUTH84}\\nocite{holik11}', '', 'unsrt'), { 'refs.bib': BIB });
  assert.deepEqual(entries(html).map((e) => e[1].slice(0, 12)), ['Donald E. Kn', 'Lukáš Holík.']);
  assert.match(text(html), /^\[1\]/);
});

test('citations: natbib\'s and biblatex\'s commands, numeric and author–year', () => {
  const body = '\\citet{lengal21}; \\citep[see][ch.~2]{knuth84,abdulla19}; \\citeauthor{abdulla19}; \\citeyear{knuth84}; \\Citeauthor{tr}; \\textcite{tr}; \\parencite{knuth84}; \\autocite{zz}; \\citealp{knuth84}';
  const num = R(MAIN(body), { 'refs.bib': BIB });
  assert.equal(text(num.split('<section')[0]), 'Lengál et al. [4]; [see 3, 1, ch.\u00a02]; Abdulla et al.; 1984; Dupont and de la Cruz; Dupont and de la Cruz [2]; [3]; [?]; 3');
  const ay = R(MAIN(body, '\\usepackage{natbib}', 'plainnat'), { 'refs.bib': BIB });
  assert.equal(text(ay.split('<section')[0]), 'Lengál et al. (2021); (see Knuth, 1984; Abdulla et al., 2019, ch.\u00a02); Abdulla et al.; 1984; Dupont and de la Cruz; Dupont and de la Cruz (2020); (Knuth, 1984); (?); Knuth, 1984');
  // (no labels in an author–year list)
  assert.deepEqual(entries(ay).map((e) => e[0]), ['', '', '', '']);
  const alpha = R(MAIN('\\cite{lengal21,knuth84}', '', 'alpha'), { 'refs.bib': BIB });
  assert.match(text(alpha), /^\[LRV21, Knu84\]/);
  assert.deepEqual(entries(alpha).map((e) => e[0]), ['Knu84', 'LRV21']);
});

test('the bibliography: the document\'s language (References, Literatura), a report\'s Bibliography; in its place', () => {
  const cs = R(doc('\\cite{knuth84}\n\\bibliography{refs}', '\\usepackage[czech]{babel}'), { 'refs.bib': BIB });
  assert.match(cs, /<h2 class="ltx-h ltx-section"[^>]*>Reference<\/h2>/);
  const rep = R(doc('\\chapter{A}\\cite{knuth84}\n\\bibliography{refs}', '\\usepackage[czech]{babel}', 'report'), { 'refs.bib': BIB });
  assert.match(rep, /<h1 class="ltx-h ltx-chapter"[^>]*>Literatura<\/h1>/);
  const en = R(doc('\\chapter{A}\\cite{knuth84}\n\\bibliography{refs}\n\\chapter{After}', '', 'book'), { 'refs.bib': BIB });
  assert.ok(en.indexOf('Bibliography') < en.indexOf('After'));
  // the list is one block, on the line of the \bibliography
  assert.match(en, /<section class="ltx-bibliography" data-line="4">/);
});

test('a missing .bib, one being read: a note; the citations keep their keys until something is read', () => {
  const missing = R(MAIN('\\cite{knuth84}'), { 'refs.bib': null });
  assert.match(text(missing), /From refs\.bib not found/);
  assert.match(missing, /<span class="ltx-citekey">knuth84<\/span>/);
  const loading = R(MAIN('\\cite{knuth84}'), {});
  assert.match(text(loading), /From refs\.bib loading…/);
  // one of two missing: the other's entries
  const one = R(doc('\\cite{knuth84}\\bibliography{refs,other}'), { 'refs.bib': BIB, 'other.bib': null });
  assert.equal(entries(one).length, 1);
  assert.match(text(one), /From refs\.bib, other\.bib not found/);
});

test('a .bib in a subdirectory, a main file in one: the link is relative to the main file', () => {
  const html = R(MAIN('\\cite{knuth84}').replace('{refs}', '{bib/refs}'), { 'docs/bib/refs.bib': BIB }, 'docs/main.tex');
  assert.equal(entries(html).length, 1);
  assert.match(html, /<a class="ltx-bibfile" href="bib\/refs\.bib" title="open docs\/bib\/refs\.bib">bib\/refs\.bib<\/a>/);
});

test('a .bbl (BibTeX\'s output, committed) is preferred: its thebibliography, natbib\'s labels; the .bib linked', () => {
  const bbl = String.raw`\begin{thebibliography}{2}
\providecommand{\natexlab}[1]{#1}
\expandafter\ifx\csname urlstyle\endcsname\relax\fi

\bibitem[Knuth(1984)]{knuth84}
Donald~E. Knuth.
\newblock \emph{The {\TeX}book}.
\newblock Addison-Wesley, 1984.

\bibitem[Leng\'al et~al.(2021{\natexlab{a}})Leng\'al, Rogalewicz, and Vojnar]{lengal21}
O.~Leng\'al, A.~Rogalewicz, and T.~Vojnar.
\newblock From the bbl.
\end{thebibliography}`;
  const files = { 'docs/refs.bib': BIB, 'docs/main.bbl': bbl };
  const ay = R(MAIN('\\citet{lengal21}, \\citep{knuth84}', '\\usepackage{natbib}', 'plainnat'), files, 'docs/main.tex');
  assert.equal(text(ay.split('<section')[0]), 'Lengál et al. (2021a), (Knuth, 1984)');
  assert.deepEqual(entries(ay).map((e) => e[1].replace(/\u00a0/g, ' ')), ['Donald E. Knuth. The TeXbook. Addison-Wesley, 1984.', 'O. Lengál, A. Rogalewicz, and T. Vojnar. From the bbl.']);
  assert.match(ay, /From <a class="ltx-bibfile" href="main\.bbl" title="open docs\/main\.bbl">main\.bbl<\/a> \(BibTeX's output\), made from <a class="ltx-bibfile" href="refs\.bib"/);
  const num = R(MAIN('\\cite{lengal21,knuth84}'), files, 'docs/main.tex');
  assert.match(text(num), /^\[2, 1\]/);
  assert.deepEqual(entries(num).map((e) => e[0]), ['1', '2']);
  assert.deepEqual(latexIncludes(MAIN('x'), { path: 'docs/main.tex', files }).used, ['docs/refs.bib', 'docs/main.bbl']);
});

test('one numbering across the included files: a chapter\'s citation, the main file\'s bibliography', () => {
  const main = doc('\\input{ch/a}\n\\input{ch/b}\n\\bibliographystyle{unsrt}\n\\bibliography{refs}');
  const html = R(main, { 'ch/a.tex': '\\section{A}\\cite{knuth84}', 'ch/b.tex': '\\section{B}\\cite{lengal21} and \\cite{knuth84}', 'refs.bib': BIB });
  assert.match(text(html), /A \[1\] .*B \[2\] and \[1\]/);
  assert.deepEqual(entries(html).map((e) => e[0] + e[1].slice(0, 6)), ['1Donald', '2Ondřej']);
  // the bibliography in a chapter of its own
  const back = R(doc('\\cite{knuth84}\\input{back}'), { 'back.tex': '\\bibliographystyle{plain}\\bibliography{refs}', 'refs.bib': BIB });
  assert.match(back, /<section class="ltx-bibliography" data-line="\d+" data-file="back\.tex" data-file-line="0">/);
  assert.equal(entries(back).length, 1);
});

test('without the files (a file of no repository): the old note, the keys', () => {
  const html = renderLatex(MAIN('\\cite{knuth84}'));
  assert.match(text(html), /BibTeX is not run here/);
});
