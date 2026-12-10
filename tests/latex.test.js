// src/latex.js: a LaTeX file as HTML, as the preview shows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderLatex, latexOutline } from '../src/latex.js';
import { splitBlocks } from '../src/renderjob.js';
import { assertLinear } from './timing.js';

const TODAY = new Date(2026, 11, 10);
const R = (src) => renderLatex(src, { today: TODAY });
/** A document of class `cls` (and preamble `pre`) around `body`. */
const doc = (body, pre = '', cls = 'article') => R(`\\documentclass{${cls}}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`);
/** The text a reader sees (maths as its TeX). */
const text = (html) => html.replace(/<math\b[\s\S]*?<annotation[^>]*>([\s\S]*?)<\/annotation>[\s\S]*?<\/math>/g, '[$1]')
  .replace(/<[^>]*>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/[ \t\n]+/g, ' ').trim();
/** The text of the elements with class `cls`. */
const all = (html, re) => [...html.matchAll(re)].map((m) => text(m[1]));
// (a heading's number and title, a space between them)
const headings = (html) => all(html.replace(/<\/span>/g, '</span> '), /<h\d class="ltx-h[^"]*"[^>]*>([\s\S]*?)<\/h\d>/g);

test('a document: the body only, in one element, every top-level block with its source line', () => {
  const src = '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\section{One}\nText here.\n\nMore\ntext.\n\\[ x \\]\n\\end{document}\nafter the end\n';
  const html = R(src);
  assert.match(html, /^<div class="ltx-doc">\n[\s\S]*\n<\/div>$/);
  assert.doesNotMatch(html, /usepackage|amsmath|after the end/);
  const blocks = splitBlocks(html);
  assert.ok(blocks.chunks.length === 4, blocks.chunks.join('\n---\n'));
  assert.deepEqual(blocks.bases, [3, 4, 6, 8]);
  for (const c of blocks.chunks) assert.match(c, /^\s*<\w+[^>]* data-line="\d+"/, c);
});

test('without \\begin{document} (a chapter read on its own), all of it is the body', () => {
  const html = R('\\chapter{Intro}\nSome text.\n\\section{More}\n');
  assert.deepEqual(headings(html), ['Chapter 1 Intro', '1.1 More']);
});

test('paragraphs: blank lines, \\par; a single line\'s end is a space; comments, but not \\%', () => {
  const html = doc('One\ntwo. % a comment\nThree\n\nFour\\par Five 50\\% off');
  assert.deepEqual(all(html, /<p[^>]*>([\s\S]*?)<\/p>/g), ['One two. Three', 'Four', 'Five 50% off']);
  // a comment eats its line's end (no space), and a comment line no paragraph
  assert.match(doc('ab%\ncd\n% whole line\nef'), />abcd ef</);
  // the line after a comment line, blank: a new paragraph
  assert.equal(all(doc('a\n% c\n\nb'), /<p[^>]*>([\s\S]*?)<\/p>/g).length, 2);
});

test('special characters, quotes, dashes, ties, ellipses, logos', () => {
  const t = text(doc("\\$5 \\& \\# \\_ \\{x\\} \\textbackslash{} ``quoted'' `single' a--b a---b a~b \\ldots{} \\LaTeX{} \\TeX\\ is"));
  assert.equal(t, '$5 & # _ {x} \\ “quoted” ‘single’ a–b a—b a\u00a0b … LaTeX TeX is');
  // a control word eats the spaces after it, as in TeX
  assert.equal(text(doc('\\LaTeX is')), 'LaTeXis');
});

test('accents: Czech and Slovak come out right; UTF-8 passes through', () => {
  const t = text(doc("P\\v{r}\\'{\\i}li\\v{s} \\v{z}lu\\v{t}ou\\v{c}k\\'y k\\r{u}\\v{n} \\'up\\v{e}l \\v{d}\\'abelsk\\'e \\'ody; \\v Cesk\\'a \\v{S}koda, \\^{o}, \\\"o, \\H{o}, \\c{c}, \\k{a}, \\={a}, \\.{z}, \\u{a}, \\~{n}, \\`a, {\\i}, \\ss, \\o, \\aa, \\L, \\v{l}, \\'{l}, \\^{}, \\~{}"));
  assert.equal(t, 'Příliš žluťoučký kůň úpěl ďábelské ódy; Česká Škoda, ô, ö, ő, ç, ą, ā, ż, ă, ñ, à, ı, ß, ø, å, Ł, ľ, ĺ, ^, ~');
  assert.equal(text(doc('Příliš žluťoučký kůň — 日本語')), 'Příliš žluťoučký kůň — 日本語');
});

test('formatting: commands, nested, and declarations to the end of their group', () => {
  const html = doc('\\textbf{b \\emph{e}} \\textit{i \\emph{up}} {\\bf B {\\it BI} B} \\texttt{t} \\textsc{s} \\underline{u} x\\textsuperscript{2} H\\textsubscript{2}O {\\small s} \\bfseries rest');
  assert.match(html, /<strong>b<\/strong> <strong><em>e<\/em><\/strong>/);
  assert.match(html, /<em>i<\/em> up/); // \emph in italics: upright
  assert.match(html, /<strong>B<\/strong> <strong><em>BI<\/em><\/strong> <strong>B<\/strong>/);
  assert.match(html, /<span class="ltx-tt">t<\/span>/);
  assert.match(html, /<span class="ltx-sc">s<\/span>/);
  assert.match(html, /<u>u<\/u>/);
  assert.match(html, /x<sup>2<\/sup> H<sub>2<\/sub>O/);
  assert.match(html, /<span class="ltx-size-s1">s<\/span>/);
  assert.match(html, /<strong>rest<\/strong>/);
  // a declaration ends with its environment too
  assert.match(doc('\\begin{center}\\bfseries a\\end{center} b'), /<strong>a<\/strong>[\s\S]*<p[^>]*>b<\/p>/);
});

test('line breaks, layout commands ignored, \\today in the document\'s language', () => {
  const html = doc('a\\\\b\\newline c\\\\[2mm] d \\vspace{1cm} e \\hspace*{2em}f\\noindent\\clearpage\\newpage g \\today');
  assert.equal(all(html, /<p[^>]*>([\s\S]*?)<\/p>/g)[0], 'abc d e fg December 10, 2026');
  assert.equal((html.match(/<br>/g) || []).length, 3);
  assert.match(doc('\\today', '\\usepackage[czech]{babel}'), />10\. prosince 2026</);
  assert.match(doc('\\today', '\\usepackage[slovak]{babel}'), />10\. decembra 2026</);
});

test('\\verb and verbatim text keep their characters, comments and all', () => {
  const html = doc('a \\verb|\\foo{%}| b \\verb+x$y+\n\\begin{verbatim}\n  \\section{not} % kept\n<b>\n\\end{verbatim}');
  assert.match(html, /<code class="ltx-code">\\foo\{%\}<\/code> b <code class="ltx-code">x\$y<\/code>/);
  assert.match(html, /<pre class="ltx-verbatim" data-line="\d+"><code> {2}\\section\{not\} % kept\n&lt;b&gt;\n<\/code><\/pre>/);
  assert.doesNotMatch(html, /ltx-h/);
});

test('code listings: lstlisting and minted, coloured when the language is known', () => {
  const html = doc('\\begin{lstlisting}[language=Python]\ndef f(): return 1 # c\n\\end{lstlisting}\n\\begin{minted}{js}\nconst x = 1;\n\\end{minted}\n\\begin{lstlisting}\nplain\n\\end{lstlisting}');
  assert.match(html, /<code class="language-python"><span class="pl-k">def<\/span>/);
  assert.match(html, /<code class="language-js"><span class="pl-k">const<\/span>/);
  assert.match(html, /<code>plain\n<\/code>/);
});

test('sections numbered as in an article; starred ones and \\paragraph not', () => {
  const html = doc('\\section{A}\\subsection{B}\\subsubsection{C}\\paragraph{D}\\section*{E}\\section{F}\\subsection{G}');
  assert.deepEqual(headings(html), ['1 A', '1.1 B', '1.1.1 C', 'D', 'E', '2 F', '2.1 G']);
  assert.match(html, /<h2 class="ltx-h ltx-section" id="user-content-ltx-sec-a"/);
  assert.match(html, /<h4 class="ltx-h ltx-subsubsection"/);
});

test('in a report or a book: chapters, sections within them; \\part in Roman', () => {
  const html = doc('\\part{P}\\chapter{A}\\section{B}\\subsection{C}\\subsubsection{D}\\chapter*{Preface}\\chapter{E}\\section{F}', '', 'report');
  assert.deepEqual(headings(html), ['Part I P', 'Chapter 1 A', '1.1 B', '1.1.1 C', 'D', 'Preface', 'Chapter 2 E', '2.1 F']);
  assert.match(doc('\\chapter{A}', '\\usepackage[czech]{babel}', 'book'), /<span class="ltx-chapname">Kapitola 1<\/span>A/);
  // secnumdepth
  assert.deepEqual(headings(doc('\\section{A}\\subsection{B}', '\\setcounter{secnumdepth}{1}')), ['1 A', 'B']);
});

test('the appendix: letters, and "Appendix" for a chapter', () => {
  assert.deepEqual(headings(doc('\\section{A}\\appendix\\section{X}\\subsection{Y}\\section{Z}')), ['1 A', 'A X', 'A.1 Y', 'B Z']);
  assert.deepEqual(headings(doc('\\chapter{A}\\appendix\\chapter{X}\\section{Y}', '', 'report')), ['Chapter 1 A', 'Appendix A X', 'A.1 Y']);
  const html = doc('\\appendix\\section{X}\\label{x} See \\autoref{x}.');
  assert.match(text(html), /See Appendix\sA\.$/);
});

test('the table of contents, linked, with what comes after it (two passes)', () => {
  const html = doc('\\tableofcontents\n\\section{Intro}\\subsection[Short]{A long title\\footnote{n}}\\section*{Not listed}\\section{End}');
  const toc = html.match(/<div class="ltx-toc"[^>]*>([\s\S]*?)<\/div>\n/)[1];
  assert.match(toc, /<div class="ltx-toc-title">Contents<\/div>/);
  assert.deepEqual(all(toc, /<li[^>]*>([\s\S]*?)<\/li>/g), ['1Intro', '1.1Short', '2End']);
  assert.match(toc, /<a href="#ltx-sec-intro">/);
  assert.match(doc('\\tableofcontents\\section{A}', '\\usepackage[czech]{babel}'), /Obsah/);
});

test('\\label and \\ref: forward and back, \\eqref, \\pageref, \\autoref, \\cref; undefined as ??', () => {
  const html = doc('See \\ref{s2}, \\eqref{e}, \\pageref{s2}, \\autoref{s2}, \\cref{f}, \\Cref{e}, \\ref{nope}.\n'
    + '\\section{One}\\section{Two}\\label{s2}\n\\begin{equation}x\\label{e}\\end{equation}\n'
    + '\\begin{figure}\\caption{C}\\label{f}\\end{figure}');
  const p = all(html, /<p[^>]*>([\s\S]*?)<\/p>/g)[0];
  assert.equal(p, 'See 2, (1), ↑, Section\u00a02, figure\u00a01, Equation\u00a0(1), ??.');
  assert.match(html, /<a class="ltx-ref" href="#ltx-sec-two">2<\/a>/);
  assert.match(html, /<a class="ltx-ref" href="#ltx-eq-1">\(1\)<\/a>/);
  assert.match(html, /<span class="ltx-undef" title="undefined reference: nope">\?\?<\/span>/);
  // a label in the text, after a heading, is the heading's
  assert.match(doc('\\section{A}Text \\label{a}. \\ref{a}'), /<a class="ltx-ref" href="#ltx-sec-a">1<\/a>/);
  // Czech words for \autoref
  assert.match(text(doc('\\section{A}\\label{a}\\autoref{a}', '\\usepackage[czech]{babel}')), /Sekce\u00a01/);
});

test('footnotes: numbered, linked both ways, at the end (a report\'s at each chapter\'s end)', () => {
  const html = doc('A\\footnote{First.} b\\footnote{Second, \\emph{with} more.}');
  assert.deepEqual(all(html, /<sup class="ltx-fnref">([\s\S]*?)<\/sup>/g), ['1', '2']);
  assert.match(html, /<a href="#ltx-fn-1" id="user-content-ltx-fnref-1">1<\/a>/);
  assert.match(html, /<div class="ltx-footnotes" data-line="\d+"><div class="ltx-fn" id="user-content-ltx-fn-1"><span class="ltx-fnnum">1<\/span><div class="ltx-fnbody"><p[^>]*>First\.<\/p> <a class="ltx-fnback" href="#ltx-fnref-1"/);
  const rep = doc('\\chapter{A}x\\footnote{a}\\chapter{B}y\\footnote{b}', '', 'report');
  assert.deepEqual(all(rep, /<sup class="ltx-fnref">([\s\S]*?)<\/sup>/g), ['1', '1']);
  assert.equal((rep.match(/class="ltx-footnotes"/g) || []).length, 2);
  assert.ok(rep.indexOf('ltx-footnotes') < rep.indexOf('Chapter 2'));
});

test('\\url and \\href: links, as Markdown\'s are safe (no javascript:), relative ones left to the page', () => {
  const html = doc('\\url{https://example.com/a_b%20c#x} \\href{https://example.com}{the \\emph{site}} \\href{javascript:alert(1)}{bad} \\href{other.tex}{rel} \\href{mailto:a@b.c}{mail}');
  assert.match(html, /<a href="https:\/\/example\.com\/a_b%20c#x"><span class="ltx-tt ltx-url">https:\/\/example\.com\/a_b%20c#x<\/span><\/a>/);
  assert.match(html, /<a href="https:\/\/example\.com">the <em>site<\/em><\/a>/);
  assert.match(html, / bad /);
  assert.doesNotMatch(html, /javascript/);
  assert.match(html, /<a href="other\.tex">rel<\/a>/);
  assert.match(html, /<a href="mailto:a@b\.c">mail<\/a>/);
});

test('lists: itemize, enumerate (1. (a) i. A.), description, \\item[…], nested; \\ref to an item', () => {
  const html = doc('\\begin{enumerate}\\item a\\begin{enumerate}\\item b\\label{ib}\\begin{enumerate}\\item c\\begin{enumerate}\\item d\\end{enumerate}\\end{enumerate}\\end{enumerate}\\item[*] e\\item f\\end{enumerate} \\ref{ib}');
  assert.deepEqual(all(html, /<span class="ltx-itemlabel">([\s\S]*?)<\/span>/g), ['1.', '(a)', 'i.', 'A.', '*', '2.']);
  assert.match(text(html), /f 1a$/);
  const ul = doc('\\begin{itemize}\\item x\\begin{itemize}\\item y\\end{itemize}\\end{itemize}\\begin{description}\\item[Term] def\\end{description}');
  assert.deepEqual(all(ul, /<span class="ltx-itemlabel">([\s\S]*?)<\/span>/g), ['•', '–']);
  assert.match(ul, /<dl class="ltx-description" data-line="\d+"><dt data-line="\d+">Term<\/dt><dd><p[^>]*>def<\/p><\/dd><\/dl>/);
  // enumitem's label= and start=, the enumerate package's [(i)]
  assert.deepEqual(all(doc('\\begin{enumerate}[label=(\\roman*), start=3]\\item x\\end{enumerate}\\begin{enumerate}[(a)]\\item y\\item z\\end{enumerate}'),
    /<span class="ltx-itemlabel">([\s\S]*?)<\/span>/g), ['(iii)', '(a)', '(b)']);
  // each item is its block in the source
  assert.match(doc('\\begin{itemize}\n\\item a\n\\item b\n\\end{itemize}'), /<li data-line="4">[\s\S]*<li data-line="5">/);
});

test('quote, quotation, verse, center, flushleft, flushright, minipage', () => {
  const html = doc('\\begin{quote}Q\\end{quote}\\begin{verse}a\\\\b\\end{verse}\\begin{center}C\\end{center}\\begin{flushright}R\\end{flushright}'
    + '\\begin{minipage}{0.45\\textwidth}M\\end{minipage}\\hfill\\begin{minipage}[t]{5cm}N\\end{minipage}');
  assert.match(html, /<blockquote class="ltx-quote" data-line="\d+"><p[^>]*>Q<\/p><\/blockquote>/);
  assert.match(html, /<blockquote class="ltx-verse"[^>]*><p[^>]*>a<br>b<\/p>/);
  assert.match(html, /<div class="ltx-env-center ltx-center"[^>]*><p class="ltx-center"[^>]*>C<\/p><\/div>/);
  assert.match(html, /<div class="ltx-env-flushright ltx-right"/);
  // minipages side by side, in one paragraph (a div, as it holds blocks)
  assert.match(html, /<div class="ltx-p" data-line="\d+"><div class="ltx-minipage" data-jb-width="45%"[^>]*><p[^>]*>M<\/p><\/div> <div class="ltx-minipage" data-jb-width="14.2em"/);
});

test('theorems: \\newtheorem\'s numbering, shared counters, within sections, starred; proofs end with ∎', () => {
  const pre = '\\newtheorem{theorem}{Theorem}[section]\n\\newtheorem{lemma}[theorem]{Lemma}\n\\theoremstyle{definition}\\newtheorem{definition}{Definition}\\newtheorem*{remark}{Remark}';
  const html = doc('\\section{S}\\begin{theorem}[Name]\\label{t}T\\end{theorem}\\begin{lemma}L\\end{lemma}\\begin{definition}D\\end{definition}'
    + '\\begin{remark}R\\end{remark}\\section{U}\\begin{theorem}T2\\end{theorem}\\begin{proof}P\\end{proof}\\begin{proof}[Sketch]Q\\end{proof} \\ref{t}, \\autoref{t}', pre);
  assert.deepEqual(all(html, /<span class="ltx-thmhead">([\s\S]*?)<\/span>/g), ['Theorem 1.1 (Name).', 'Lemma 1.2.', 'Definition 1.', 'Remark.', 'Theorem 2.1.']);
  assert.match(html, /<div class="ltx-thm ltx-thm-plain"[^>]*><p[^>]*><span class="ltx-thmhead"><strong>Theorem 1\.1<\/strong> \(Name\)<strong>\.<\/strong><\/span>/);
  assert.match(html, /<div class="ltx-thm ltx-thm-definition"/);
  assert.match(html, /<span class="ltx-proofhead">Proof\.<\/span> P <span class="ltx-qed"[^>]*>∎<\/span><\/p>/);
  assert.match(html, /<span class="ltx-proofhead">Sketch\.<\/span>/);
  assert.match(text(html), /1\.1, Theorem\u00a01\.1$/);
  // used without \newtheorem (a chapter without its preamble): numbered all the same
  assert.match(doc('\\begin{lemma}x\\end{lemma}'), /<strong>Lemma 1<\/strong>/);
  assert.match(doc('\\begin{proof}x\\end{proof}', '\\usepackage[czech]{babel}'), /Důkaz\./);
});

test('figures and tables: their content in place, captions numbered (in Czech too), \\listoffigures', () => {
  const body = '\\listoffigures\\begin{figure}[ht]\\centering\\includegraphics[width=.8\\linewidth]{img/a.png}\\caption{First}\\label{f1}\\end{figure}'
    + '\\begin{table}\\caption{Data}\\begin{tabular}{lr}a&1\\end{tabular}\\end{table}\\begin{figure}\\caption[Short]{Second}\\end{figure} \\ref{f1}';
  const html = doc(body);
  assert.deepEqual(all(html, /<div class="ltx-caption[^"]*"[^>]*>([\s\S]*?)<\/div>/g), ['Figure 1: First', 'Table 1: Data', 'Figure 2: Second']);
  assert.match(html, /<figure class="ltx-figure ltx-float-figure" id="user-content-ltx-float-1" data-line="\d+"><p class="ltx-center"[^>]*><img class="ltx-img" src="img\/a\.png" alt="img\/a\.png" data-jb-width="80%"><\/p>/);
  assert.match(html, /<div class="ltx-toc ltx-lof"[^>]*><div class="ltx-toc-title">List of Figures<\/div><ul><li><a href="#ltx-float-1"><span class="ltx-tocnum">1<\/span>First<\/a><\/li><li><a href="#ltx-float-3"><span class="ltx-tocnum">2<\/span>Short/);
  assert.match(text(html), /1$/);
  const cs = doc(body, '\\usepackage[czech]{babel}');
  assert.deepEqual(all(cs, /<span class="ltx-caplabel">([\s\S]*?)<\/span>/g), ['Obrázek 1:', 'Tabulka 1:', 'Obrázek 2:']);
  // in a report, per chapter
  assert.match(doc('\\chapter{A}\\begin{figure}\\caption{x}\\end{figure}', '', 'report'), /Figure 1\.1:/);
  // subfigures: (a), (b), referred to as 1a
  const sub = doc('\\begin{figure}\\begin{subfigure}{0.5\\textwidth}\\caption{L}\\label{l}\\end{subfigure}\\begin{subfigure}{0.5\\textwidth}\\caption{R}\\end{subfigure}\\caption{Both}\\end{figure}\\ref{l}');
  assert.deepEqual(all(sub, /<span class="ltx-caplabel">([\s\S]*?)<\/span>/g), ['(a)', '(b)', 'Figure 1:']);
  assert.match(text(sub), /1a$/);
});

test('\\includegraphics: relative paths, the extensions LaTeX would try, PDF and EPS shown as a box', () => {
  const html = doc('\\includegraphics{plot}\\includegraphics[scale=0.5]{fig/diagram.pdf}\\includegraphics{photo.JPG}');
  assert.match(html, /<img class="ltx-img" src="plot\.png" alt="plot" data-ltx-try="plot\.png\|plot\.jpg\|plot\.jpeg\|plot\.svg\|plot\.gif\|plot\.webp\|plot\.pdf\|plot\.eps">/);
  assert.match(html, /<span class="ltx-noimg" title="fig\/diagram\.pdf: a PDF or PostScript image[^"]*">fig\/diagram\.pdf<\/span>/);
  assert.match(html, /<img class="ltx-img" src="photo\.JPG" alt="photo\.JPG">/);
  // \graphicspath: its directories too
  assert.match(doc('\\includegraphics{a}', '\\graphicspath{{figs/}{img/}}'), /data-ltx-try="a\.png\|[^"]*\|figs\/a\.png\|[^"]*\|img\/a\.png/);
});

test('tabular: columns l c r p{…}, rules (\\hline, booktabs), vertical bars, \\multicolumn, & and \\\\ inside groups', () => {
  const html = doc('\\begin{tabular}{|l|c|r|p{3cm}}\\hline\nA & B & C & D \\\\\\hline\n{a & b} & $x & y$ & \\multicolumn{2}{c|}{wide} \\\\\n\\hline\\end{tabular}');
  const rows = [...html.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/g)];
  assert.equal(rows.length, 2);
  assert.match(rows[0][1], /class="ltx-rule-above"/);
  assert.match(rows[1][1], /class="ltx-rule-above ltx-rule-below"/);
  assert.deepEqual(all(rows[1][2], /<td[^>]*>([\s\S]*?)<\/td>/g), ['a & b', '[x & y]', 'wide']);
  // (a bar between two columns: the left one's of the column after it)
  assert.match(rows[0][2], /^<td class="ltx-l ltx-vl">A<\/td><td class="ltx-c ltx-vl">B<\/td><td class="ltx-r ltx-vl">C<\/td><td class="ltx-l ltx-wrap ltx-vl">D<\/td>$/);
  assert.match(rows[1][2], /<td class="ltx-c ltx-vr" colspan="2">wide<\/td>/);
  const bt = doc('\\begin{tabular}{@{}lS[table-format=2.1]@{}}\\toprule a & 1 \\\\\\midrule b & 2\\\\\\bottomrule\\end{tabular}');
  assert.match(bt, /<tr class="ltx-rule-above ltx-thick-above"[^>]*><td class="ltx-l">a<\/td><td class="ltx-c">1<\/td><\/tr><tr class="ltx-rule-above ltx-rule-below ltx-thick-below"/);
  // tabularx's width, *{n}{…}
  assert.match(doc('\\begin{tabularx}{\\textwidth}{*{3}{X}}a&b&c\\end{tabularx}'), /<td class="ltx-l ltx-wrap">a<\/td><td class="ltx-l ltx-wrap">b<\/td><td class="ltx-l ltx-wrap">c<\/td>/);
});

test('the bibliography: \\bibitem numbered, \\cite linked (several keys, a note); \\bibliography alone shows the keys', () => {
  const html = doc('\\cite{b}, \\cite[p.~3]{a,b}, \\citep{zz}.\n\\begin{thebibliography}{9}\n\\bibitem{a} A. Author. \\newblock Title.\n\\bibitem[Knu84]{b} D. Knuth.\n\\end{thebibliography}');
  assert.equal(all(html, /<p[^>]*>([\s\S]*?)<\/p>/g)[0], '[Knu84], [1, Knu84, p.\u00a03], [?].');
  // (its tooltip: the entry's text)
  assert.match(html, /<a class="ltx-cite" href="#ltx-bib-a" title="A\. Author\. Title\.">1<\/a>/);
  assert.match(html, /<section class="ltx-bibliography"[^>]*><h2 class="ltx-h ltx-section"[^>]*>References<\/h2><div class="ltx-bibitem" id="user-content-ltx-bib-a" data-line="\d+"><span class="ltx-biblabel">\[1\]<\/span>/);
  assert.match(doc('\\begin{thebibliography}{9}\\bibitem{a}x\\end{thebibliography}', '', 'book'), /<h1 class="ltx-h ltx-chapter"[^>]*>Bibliography<\/h1>/);
  const bib = doc('As \\cite{knuth84, lamport}.\n\\bibliographystyle{plain}\\bibliography{refs,more.bib}');
  assert.match(bib, /\[<span class="ltx-citekey">knuth84<\/span>, <span class="ltx-citekey">lamport<\/span>\]/);
  assert.match(text(bib), /From refs\.bib, more\.bib: BibTeX is not run here/);
});

test('maths: inline and displayed in each spelling, through texmath.js', () => {
  const html = doc('$a^2$ and \\(b_1\\) and $$c$$ and \\[d\\] \\begin{equation*}e\\end{equation*}\\begin{math}f\\end{math}\\begin{displaymath}g\\end{displaymath}\\ensuremath{h}');
  assert.equal((html.match(/<span class="math math-inline"/g) || []).length, 4);
  assert.equal((html.match(/<div class="math math-display"/g) || []).length, 4);
  for (const t of ['a^2', 'b_1', 'c', 'd', 'e', 'f', 'g', 'h']) assert.match(html, new RegExp(`<annotation encoding="application/x-tex">\\s*${t.replace('^', '\\^')}\\s*</annotation>`), t);
  assert.doesNotMatch(html, /ltx-eqno/);
  // an unclosed $ is a dollar sign; \text{$…$} inside maths is not its end
  assert.match(doc('costs $5\n\nnext'), /<p[^>]*>costs \$5<\/p>/);
  assert.match(doc('$\\text{a $b$ c}$'), /<annotation encoding="application\/x-tex">\\text\{a \$b\$ c\}<\/annotation>/);
});

test('equations numbered: equation, align rows (\\nonumber, \\notag, \\tag), multline, gather, eqnarray; per chapter in a report', () => {
  const html = doc('\\begin{equation}a\\label{a}\\end{equation}\\begin{align}b&=c\\label{b}\\\\d&=e\\nonumber\\\\f&=g\\tag{*}\\label{s}\\\\h&=i\\notag\\end{align}'
    + '\\begin{gather}j\\\\k\\end{gather}\\begin{multline}l\\\\m\\label{m}\\end{multline}\\begin{eqnarray}n&=&o\\end{eqnarray}\\begin{align*}p\\end{align*} \\eqref{a} \\eqref{b} \\eqref{s} \\eqref{m}');
  assert.deepEqual(all(html, /<span class="ltx-eqno">([\s\S]*?)<\/span>/g), ['(1)']);
  // the rows' numbers (multline's on its last row)
  const tags = [...html.matchAll(/<mtd columnalign="right" class="tex-eqpad tex-eqno">(?:<mtext>([^<]*)<\/mtext>)?<\/mtd>/g)].map((m) => m[1] ?? '');
  assert.deepEqual(tags, ['(2)', '', '(*)', '', '(3)', '(4)', '', '(5)', '(6)']);
  assert.match(text(html), /\(1\) \(2\) \(\*\) \(5\)$/);
  assert.match(doc('\\chapter{A}\\begin{equation}x\\end{equation}\\chapter{B}\\begin{equation}y\\end{equation}', '', 'report'), /\(1\.1\)[\s\S]*\(2\.1\)/);
  assert.match(doc('\\section{A}\\section{B}\\begin{equation}x\\end{equation}', '\\numberwithin{equation}{section}'), /\(2\.1\)/);
});

test('the document\'s macros: \\newcommand (arguments, a default), \\def, \\DeclareMathOperator, \\newenvironment, in text and maths', () => {
  const pre = '\\newcommand{\\R}{\\mathbb{R}}\n\\newcommand{\\term}[1]{\\emph{#1}}\n\\newcommand{\\pair}[2][x]{(#1,#2)}\n\\def\\name{Ada}\n\\DeclareMathOperator{\\rank}{rank}\n'
    + '\\newenvironment{note}[1]{\\begin{quote}\\textbf{#1:}}{\\end{quote}}';
  const html = doc('A \\term{word} by \\name, $x\\in\\R$, $\\rank A$, \\pair{y}, \\pair[a]{b}.\n\\begin{note}{Hint}inside\\end{note}\n\\newcommand{\\later}{L}\\later', pre);
  assert.match(html, /A <em>word<\/em> by Ada, /);
  assert.match(html, /<annotation encoding="application\/x-tex">x\\in\\mathbb\{R\}<\/annotation>/);
  assert.match(html, /<annotation encoding="application\/x-tex">\\operatorname\{rank\}A<\/annotation>/);
  assert.match(html, /\(x,y\), \(a,b\)\./);
  assert.match(html, /<blockquote class="ltx-quote"[^>]*><p[^>]*><strong>Hint:<\/strong>inside<\/p><\/blockquote>/);
  assert.match(html, />L<\/p>/);
  // a macro that never stops is an error in its place, not a hang
  const loop = doc('\\def\\a{\\a\\a}\\a x');
  assert.match(loop, /class="ltx-error"/);
  // the lines stay where they were, whatever a definition or a macro spans
  const lines = R('\\begin{document}\n\\newcommand{\\x}{%\n  two\n  lines}\n\\x{}\n\nafter\n\\end{document}');
  assert.match(lines, /<p data-line="4">two lines<\/p>\n<p data-line="6">after<\/p>/);
});

test('\\input and \\include: a link to the file (not read), its extension added', () => {
  const html = doc('\\input{chapters/one}\n\\include{two.tex}\n\\subfile{sub/x}');
  assert.match(html, /<div class="ltx-input" data-line="3" title="chapters\/one\.tex: not read here; open it to see it"><a href="chapters\/one\.tex">\\input\{chapters\/one\}<\/a><\/div>/);
  assert.match(html, /<a href="two\.tex">\\include\{two\.tex\}<\/a>/);
  assert.match(html, /<a href="sub\/x\.tex">/);
});

test('the title: \\maketitle with title, authors (\\and), \\thanks, the date (\\today by default); the abstract', () => {
  const html = doc('\\maketitle\\begin{abstract}Short.\\end{abstract}', '\\title{On \\LaTeX}\\author{A. One\\thanks{Funded.} \\and B. Two}');
  assert.match(html, /<div class="ltx-titleblock" data-line="\d+"><div class="ltx-title">On LaTeX<\/div><div class="ltx-authors"><span class="ltx-author">A\. One<sup class="ltx-fnref"><a[^>]*>\*<\/a><\/sup><\/span><span class="ltx-author">B\. Two<\/span><\/div><div class="ltx-date">December 10, 2026<\/div><\/div>/);
  assert.match(html, /<div class="ltx-abstract"[^>]*><div class="ltx-abstract-title">Abstract<\/div><p[^>]*>Short\.<\/p><\/div>/);
  assert.match(html, /<span class="ltx-fnnum">\*<\/span>/);
  assert.match(doc('\\maketitle', '\\title{T}\\date{}'), /<div class="ltx-title">T<\/div><\/div>/);
  // the language: babel's last option, polyglossia's, the class's; the page's lang
  for (const pre of ['\\usepackage[english,czech]{babel}', '\\usepackage{polyglossia}\\setdefaultlanguage{czech}']) {
    const cs = doc('\\begin{abstract}x\\end{abstract}', pre);
    assert.match(cs, /^<div class="ltx-doc" lang="cs">/, pre);
    assert.match(cs, /Abstrakt/, pre);
  }
  assert.match(R('\\documentclass[a4paper,slovak]{article}\\begin{document}\\begin{abstract}x\\end{abstract}\\end{document}'), /lang="sk"[\s\S]*Abstrakt/);
  assert.match(doc('x', '\\usepackage[czech,english]{babel}'), /^<div class="ltx-doc">/);
});

test('what it does not know: a command\'s arguments shown (marked), its name alone muted; an environment\'s content', () => {
  const html = doc('a \\foo{shown}[opt]{too} b \\bar c \\begin{weird}{x}inside\\end{weird} \\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}');
  assert.match(html, /a <span class="ltx-unknowncmd" title="\\foo: not known here">shown too<\/span> b <span class="ltx-unknown" title="\\bar: not known here">\\bar<\/span>c/);
  assert.match(html, /<div class="ltx-env ltx-unknownenv"[^>]*title="\\begin\{weird\}: not known here, its content shown"><p[^>]*>xinside<\/p><\/div>/);
  assert.match(html, /<div class="ltx-placeholder"[^>]*>TikZ picture \(not drawn here\)<\/div>/);
  assert.doesNotMatch(html, /\\draw|0,0/);
  // \usepackage and the like say nothing
  assert.equal(text(doc('\\usepackage{x}\\setlength{\\parindent}{0pt}\\pagestyle{empty}\\definecolor{c}{rgb}{1,0,0}y')), 'y');
});

test('malformed: unbalanced braces, \\begin without \\end, \\end without \\begin, a stray }', () => {
  // a group never closed runs to the end, as LaTeX's would
  assert.match(doc('a \\textbf{b c\n\nd'), /<strong>b c d<\/strong>/);
  assert.match(doc('a } b {'), />a b<\/p>/);
  // an environment never closed: to the end; a maths one: shown as an error, the text after it read
  assert.match(doc('\\begin{itemize}\\item a\n\nb'), /<li[^>]*><span class="ltx-itemlabel">•<\/span><p[^>]*>a<\/p><p[^>]*>b<\/p><\/li>/);
  assert.match(doc('\\begin{equation} x \n\nafter'), /<span class="ltx-error"[^>]*>\\begin\{equation\}<\/span>[\s\S]*after/);
  assert.match(doc('a \\end{itemize} b'), /a <span class="ltx-error" title="\\end\{itemize\} without its \\begin">\\end\{itemize\}<\/span> b/);
  // crossed environments: the inner one ends with the outer
  assert.match(doc('\\begin{quote}\\begin{center}x\\end{quote} y'), /<blockquote class="ltx-quote"[^>]*><div class="ltx-env-center[^>]*><p[^>]*>x<\/p><\/div><\/blockquote>\n<p[^>]*>y<\/p>/);
  // a lone backslash, an unknown accent target, an empty document
  assert.doesNotThrow(() => R('\\'));
  assert.doesNotThrow(() => R('\\v'));
  assert.equal(R(''), '<div class="ltx-doc">\n\n</div>');
});

test('deep nesting and long input finish in linear time, without overflowing the stack', () => {
  const deep = (n) => `${'{'.repeat(n)}x${'}'.repeat(n)}`;
  assert.match(R(deep(100000)), /x/);
  const bold = (n) => `${'\\textbf{'.repeat(n)}x${'}'.repeat(n)}`;
  assert.match(R(bold(20000)), /x/);
  const envs = (n) => `${'\\begin{quote}'.repeat(n)}x${'\\end{quote}'.repeat(n)}`;
  assert.match(R(envs(5000)), /x/);
  assert.match(R('\\begin{itemize}'.repeat(3000) + '\\item x'), /x/);
  const linear = (label, unit) => assertLinear(label, (n) => { const s = unit.repeat(Math.ceil(n / unit.length)); return () => R(s); }, { n: 40000 });
  assertLinear('nested groups', (n) => { const s = deep(n / 2); return () => R(s); }, { n: 40000 });
  linear('unclosed $ in groups', '${$}');
  linear('unclosed groups and options', '\\textbf{\\foo[x');
  linear('\\begin without \\end', '\\begin{a}\\end{b}');
  linear('crossed environments', '\\begin{quote}\\begin{center}\\end{quote}');
  linear('unclosed maths', '\\[ x \\( y $$ z \\begin{equation} ');
  linear('unclosed verbatim and \\verb', '\\verb|x \\begin{verbatim} ');
  linear('items without a list', '\\item[x] \\bibitem{k} ');
  linear('tables', '\\begin{tabular}{|l|*{3}{c}|}a&b\\\\\\hline ');
});

test('a long document (1 MB) renders in linear time', () => {
  const chunk = '\\section{Part}\\label{s}\nSome text with $x^2$ maths, \\textbf{bold} and a ref~\\ref{s} and a note\\footnote{n}.\n\n'
    + '\\begin{itemize}\\item one\\item two\\end{itemize}\n\\begin{equation}a=b\\end{equation}\n\\begin{tabular}{lc}a&b\\\\c&d\\end{tabular}\n\n';
  const make = (n) => { const s = `\\documentclass{article}\\begin{document}\n${chunk.repeat(Math.ceil(n / chunk.length))}\\end{document}`; return () => R(s); };
  assertLinear('a document', make, { n: 1_000_000, k: 10 });
});

test('the outline (the quick switcher\'s headings): lines, levels from the highest used, plain titles; not in comments or verbatim', () => {
  const src = '\\documentclass{report}\n\\begin{document}\n\\chapter{Intro \\emph{now}}\\label{c}\n% \\section{Commented}\n\\section*[Short]{A $x$~title}\n'
    + '\\begin{verbatim}\n\\section{Verbatim}\n\\end{verbatim}\n\\subsection{Deep}\n\\end{document}\n';
  assert.deepEqual(latexOutline(src), [
    { text: 'Intro now', level: 1, line: 2 }, { text: 'A x title', level: 2, line: 4 }, { text: 'Deep', level: 3, line: 8 },
  ]);
  assert.deepEqual(latexOutline('no headings'), []);
});

test('any jumble of LaTeX\'s pieces: no exception, nothing of its own left in the text, blocks the page can cut', () => {
  const atoms = ['\\section{', '\\begin{itemize}', '\\end{itemize}', '\\item', '\\begin{enumerate}', '{', '}', '$', '$$', '\\[', '\\]', '\\(', '\\)',
    '\\begin{equation}', '\\end{equation}', '\\label{a}', '\\ref{a}', '\\footnote{', '\\textbf{', '\\begin{tabular}{lc}', '\\end{tabular}', '&', '\\\\', '\\hline',
    '\\begin{figure}', '\\end{figure}', '\\caption{', '\\includegraphics{x}', '\\verb|', '|', '%', '\n', '\n\n', ' ', 'text', 'ž', '\\v{c}', "\\'", '\\', '[', ']',
    '\\newcommand{\\x}[1]{#1#1}', '\\x{', '\\def\\y{\\y}', '\\y', '\\begin{verbatim}', '\\end{verbatim}', '\\begin{thebibliography}{9}', '\\bibitem{k}', '\\cite{k}',
    '\\begin{theorem}', '\\end{theorem}', '\\begin{proof}', '\\end{proof}', '\\multicolumn{2}{c}{', '\\begin{align}', '\\end{align}', '\\tableofcontents', '\\appendix',
    '\\chapter{', '\\begin{document}', '\\end{document}', '\\documentclass{report}', '\\newenvironment{e}{[}{]}', '\\begin{e}', '\\end{e}', '\\input{f}', '\\url{', '~', "''"];
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let k = 0; k < 400; k++) {
    const s = Array.from({ length: 1 + rnd(120) }, () => atoms[rnd(atoms.length)]).join('');
    const html = R(s);
    assert.doesNotMatch(html, /[-]/, s);
    assert.ok(splitBlocks(html), s);
  }
});

test('the output nests as written: the page can cut it into its blocks', () => {
  const html = R(`\\documentclass{report}\\begin{document}\\maketitle\\tableofcontents\\chapter{A}x\\footnote{y}\\begin{figure}\\includegraphics{a}\\caption{c}\\end{figure}
\\begin{theorem}t\\begin{itemize}\\item i\\end{itemize}\\end{theorem}\\begin{tabular}{l}a\\end{tabular}\\begin{minipage}{3cm}m\\end{minipage}
\\begin{thebibliography}{1}\\bibitem{k}b\\end{thebibliography}\\end{document}`);
  const blocks = splitBlocks(html);
  assert.ok(blocks, 'splitBlocks read it');
  for (const c of blocks.chunks) assert.match(c, /^\s*<\w+[^>]* data-line="\d+"/, c);
});
