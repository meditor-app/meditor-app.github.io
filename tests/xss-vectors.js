// Known ways of getting script into a page past an HTML sanitiser, gathered from the OWASP
// XSS filter evasion cheat sheet and DOMPurify's test suite. Each payload calls __xss(), so
// a browser run can also check that none of them fires. Used by tests/sanitize.test.js.

export const VECTORS = [
  // plain
  '<script>__xss()</script>',
  '<SCRIPT SRC=//evil.example/x.js></SCRIPT>',
  '<img src=x onerror=__xss()>',
  '<IMG SRC=x OnErRoR="__xss()">',
  '<img src=x onerror  =  __xss()>',
  '<img/src=x/onerror=__xss()>',
  '<img src="x" alt="a>b" onerror=__xss()>',
  '<<img src=x onerror=__xss()>>',
  '<img src=x onerror=__xss()//',
  '<svg onload=__xss()>',
  '<svg><script>__xss()</script></svg>',
  '<svg><a href="javascript:__xss()"><path d="M0 0"/></a></svg>',
  '<svg><animate attributeName=href to=javascript:__xss() /></svg>',
  '<math><mi xlink:href="javascript:__xss()">x</mi></math>',
  '<details open ontoggle=__xss()>x</details>',
  '<input autofocus onfocus=__xss()>',
  '<input type="image" src=x onerror=__xss()>',
  '<body onload=__xss()>',
  '<video><source onerror=__xss()></video>',
  '<marquee onstart=__xss()>x</marquee>',
  // URLs
  '<a href="javascript:__xss()">x</a>',
  '<a href=javascript:__xss()>x</a>',
  '<a href="JaVaScRiPt:__xss()">x</a>',
  '<a href="  javascript:__xss()">x</a>',
  '<a href="jav&#x61;script:__xss()">x</a>',
  '<a href="jav&#97;script:__xss()">x</a>',
  '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;__xss()">x</a>',
  '<a href="&#0000106avascript:__xss()">x</a>',
  '<a href="java&#9;script:__xss()">x</a>',
  '<a href="java&#x0A;script:__xss()">x</a>',
  '<a href="java\tscript:__xss()">x</a>',
  '<a href="javascript&colon;__xss()">x</a>',
  '<a href="javascript&#58;__xss()">x</a>',
  '<a href="vbscript:__xss()">x</a>',
  '<a href="data:text/html,<script>__xss()</script>">x</a>',
  '<img src="data:image/svg+xml,<svg onload=__xss()>">',
  '<img srcset="x, javascript:__xss() 2x">',
  '<form action="javascript:__xss()"><button>go</button></form>',
  '<button formaction="javascript:__xss()">go</button>',
  '<iframe src="javascript:__xss()"></iframe>',
  '<iframe srcdoc="<script>parent.__xss()</script>"></iframe>',
  '<object data="javascript:__xss()"></object>',
  '<embed src="javascript:__xss()">',
  '<meta http-equiv="refresh" content="0;url=javascript:__xss()">',
  '<base href="javascript:__xss()//">',
  '<link rel="stylesheet" href="javascript:__xss()">',
  // styles
  '<style>*{background:url("javascript:__xss()")}</style>',
  '<div style="background:url(javascript:__xss())">x</div>',
  // parser confusion
  '<!--><img src=x onerror=__xss()>-->',
  '<!-- --!><img src=x onerror=__xss()> -->',
  '<noscript><p title="</noscript><img src=x onerror=__xss()>">',
  '<svg></p><style><a id="</style><img src=1 onerror=__xss()>">',
  '<math><mtext><table><mglyph><style><img src=x onerror=__xss()>',
  '<textarea><img src=x onerror=__xss()></textarea>',
  '<title><img src=x onerror=__xss()></title>',
  '<a href="x" title="</a><img src=x onerror=__xss()>">x</a>',
  '<div id="x" name="y" class="toast dlg markdown-alert">x</div>',
  // Markdown
  '[x](javascript:__xss())',
  '[x](<javascript:__xss()>)',
  '[x](JAVASCRIPT:__xss())',
  '[x](jav&#x61;script:__xss())',
  '[x](javascript&colon;__xss())',
  '![x](javascript:__xss())',
  '![x" onerror="__xss()](x)',
  '[x](x "a\\" onmouseover=__xss() b")',
  '[x][r]\n\n[r]: javascript:__xss()',
  '<javascript:__xss()>',
  '[<img src=x onerror=__xss()>](x)',
  '`<img src=x onerror=__xss()>`',
  '```\n</code></pre><img src=x onerror=__xss()>\n```',
  '| a |\n| - |\n| <img src=x onerror=__xss()> |',
  '> [!NOTE]\n> <img src=x onerror=__xss()>',
  '[^1]\n\n[^1]: <img src=x onerror=__xss()>',
  '# <img src=x onerror=__xss()>',
  '---\n<script>__xss()</script>\n---',
  // named entities, decoded before the URL check
  '<a href="java&Tab;script&colon;__xss()">x</a>',
  '<a href="javascript&#58;__xss&lpar;&rpar;">x</a>',
  // HTML blocks of each kind, spanning blank lines or Markdown
  '<details>\n\n<img src=x onerror=__xss()>\n\n</details>',
  '<pre>\n\n<img src=x onerror=__xss()>\n\n</pre>',
  '<script>\n\n__xss()\n\n</script>',
  '<style>\n\n</style><img src=x onerror=__xss()>',
  '<textarea>\n\n</textarea><img src=x onerror=__xss()>',
  '<span>\n<img src=x onerror=__xss()>\n</span>',
  '<!-- x\n\n--><img src=x onerror=__xss()>',
  '<?php\n\n?><img src=x onerror=__xss()>',
  '<![CDATA[\n\n]]><img src=x onerror=__xss()>',
  '<!DOCTYPE x><img src=x onerror=__xss()>',
  '<script x="<">__xss()</script>',
  '<div\n\nonclick=__xss()>x</div>',
  '<a\t<img src=x onerror=__xss()>',
  'a <!-- b <img src=x onerror=__xss()>',
  // MathML: raw, it is dropped; the page's own (texmath.js, from $…$) escapes the TeX
  '<math><maction actiontype="statusline" xlink:href="javascript:__xss()">x<mtext>y</mtext></maction></math>',
  '<math href="javascript:__xss()"><mi>x</mi></math>',
  '<math><mi href="javascript:__xss()">x</mi></math>',
  '<math><semantics><annotation-xml encoding="text/html"><img src=x onerror=__xss()></annotation-xml></semantics></math>',
  '<math><mi><mglyph><svg><mtext><style><img src=x onerror=__xss()></style></mtext></svg></mglyph></mi></math>',
  '<math><malignmark><style><img src=x onerror=__xss()></style></malignmark></math>',
  '<math><mtext><table><mglyph><svg><mtext><textarea><path id="</textarea><img src=x onerror=__xss()>">',
  '$<img src=x onerror=__xss()>$',
  '$\\text{<script>__xss()</script>}$',
  '$x$ <math><mi xlink:href="javascript:__xss()">x</mi></math>',
  '$$\n\\href{javascript:__xss()}{x} \\unicode{60}script\\unicode{62}__xss()\n$$',
  '```math\n</math><img src=x onerror=__xss()>\n```',
  '$\\begin{array}{l" onclick="__xss()} a \\end{array}$',
  // GitHub's renderer's maths and diagrams, which the page shows itself (sanitizeGithubHtml)
  '<math-renderer class="js-inline-math">$\\href{javascript:__xss()}{x}$</math-renderer>',
  '<p><math-renderer class="js-display-math">$$&lt;/math&gt;&lt;img src=x onerror=__xss()&gt;$$</math-renderer></p><img src=x onerror=__xss()>',
  '<math-renderer class="js-inline-math" onclick="__xss()">$x$</math-renderer><math-renderer class="js-inline-math"><img src=x onerror=__xss()></math-renderer>',
  '<section data-type="mermaid"><pre lang="mermaid">&lt;img src=x onerror=__xss()&gt;</pre><img src=x onerror=__xss()></section>',
  '<section data-type="mermaid"><img src=x onerror=__xss()><pre lang="mermaid"><script>__xss()</script></pre></section>',
  // what browsers take for comments: gone, and nothing joined across them gets through
  '<scr<?x?>ipt>__xss()</scr<!x>ipt>',
  '<img src=x <!x> onerror=__xss()>',
  '<img src="<?" onerror=__xss() ?>">',
  '<![CDATA[<img src=x onerror=__xss()>]]>',
];

// The same, written as LaTeX (a .tex file, src/latex.js): URLs, paths, keys and names that a
// document gives, and raw HTML in its text, which must come out as text.
export const LATEX_VECTORS = [
  String.raw`\href{javascript:__xss()}{x}`,
  String.raw`\href{JaVaScRiPt:__xss()}{x}`,
  String.raw`\href{ javascript:__xss()}{x}`,
  String.raw`\href{java\%09script:__xss()}{x}`,
  String.raw`\href{data:text/html,<script>__xss()</script>}{x}`,
  String.raw`\href{vbscript:__xss()}{x}`,
  String.raw`\url{javascript:__xss()}`,
  String.raw`\url{"><img src=x onerror=__xss()>}`,
  String.raw`\url{https://example.com/" onmouseover="__xss()}`,
  String.raw`\href{https://example.com/"><script>__xss()</script>}{<b onclick=__xss()>x</b>}`,
  String.raw`\includegraphics{x" onerror="__xss()}`,
  String.raw`\includegraphics{javascript:__xss()}`,
  String.raw`\includegraphics[width=0.5\textwidth" onload="__xss()]{x.png}`,
  String.raw`\includegraphics{data:text/html,<script>__xss()</script>}`,
  String.raw`\graphicspath{{"><script>__xss()</script>/}}\includegraphics{pic}`,
  String.raw`\section{A}\label{"><script>__xss()</script>}\ref{"><script>__xss()</script>}`,
  String.raw`\label{x" onclick="__xss()}\ref{x" onclick="__xss()}\eqref{<img src=x onerror=__xss()>}`,
  String.raw`\cite{"><img src=x onerror=__xss()>}\bibliography{"><img src=x onerror=__xss()>}`,
  String.raw`\begin{thebibliography}{9}\bibitem{"><script>__xss()</script>} x\end{thebibliography}\cite{"><script>__xss()</script>}`,
  String.raw`\input{"><script>__xss()</script>}\include{javascript:__xss()}`,
  String.raw`\begin{"><script>__xss()</script>}x\end{"><script>__xss()</script>}`,
  String.raw`\end{<img src=x onerror=__xss()>}`,
  String.raw`\foo{<img src=x onerror=__xss()>}\bar<script>__xss()</script>`,
  String.raw`<script>__xss()</script> <img src=x onerror=__xss()> &lt;b&gt;`,
  String.raw`\verb|<script>__xss()</script>|`,
  String.raw`\begin{verbatim}<script>__xss()</script>\end{verbatim}`,
  String.raw`\begin{lstlisting}[language=html]<script>__xss()</script>\end{lstlisting}`,
  String.raw`\begin{minted}{"><script>__xss()</script>}x\end{minted}`,
  String.raw`$<script>__xss()</script>$ \[ \text{<img src=x onerror=__xss()>} \]`,
  String.raw`\begin{equation}\label{"><b>}\tag{<script>__xss()</script>}x\end{equation}`,
  String.raw`\begin{tabular}{l"><script>__xss()</script>}a & <b>b</b>\\\end{tabular}`,
  String.raw`\begin{minipage}{0.5\textwidth" onload="__xss()}x\end{minipage}`,
  String.raw`\usepackage[czech"><script>__xss()</script>]{babel}\begin{document}x\end{document}`,
  String.raw`\documentclass["><script>__xss()</script>]{article}\begin{document}x\end{document}`,
  String.raw`\newcommand{\x}{<script>__xss()</script>}\x \def\y#1{<img src=x onerror=#1>}\y{__xss()}`,
  String.raw`\newenvironment{e}{<script>}{</script>}\begin{e}__xss()\end{e}`,
  String.raw`\title{<script>__xss()</script>}\author{<img src=x onerror=__xss()>}\maketitle`,
  String.raw`\footnote{<script>__xss()</script>}\textcolor{red" onclick="__xss()}{x}`,
  String.raw`\begin{enumerate}[label=<img src=x onerror=__xss()>]\item x\end{enumerate}`,
  String.raw`\newtheorem{t}{<script>__xss()</script>}\begin{t}[<img src=x onerror=__xss()>]x\end{t}`,
  String.raw`\begin{multicols}{2" onclick="__xss()}x\end{multicols}`,
  String.raw`\selectlanguage{czech"><script>__xss()</script>}`,
];

// And a main file with the files it includes (src/latex.js renderLatex's `files`, `path`):
// names and paths of files, and their texts, in every state an include can be in (read,
// loading, missing, not readable, a cycle, left out).
const EVIL = '"><img src=x onerror=__xss()>';
export const LATEX_INCLUDE_VECTORS = [
  { text: String.raw`\input{"><img src=x onerror=__xss()>}`, files: {} },
  { text: String.raw`\input{"><img src=x onerror=__xss()>}`, files: { [`${EVIL}.tex`]: null } },
  { text: String.raw`\input{"><img src=x onerror=__xss()>}`, files: { [`${EVIL}.tex`]: false } },
  { text: String.raw`\input{"><img src=x onerror=__xss()>}`, files: { [`${EVIL}.tex`]: '<script>__xss()</script> \\section{<b onclick=__xss()>}' } },
  { text: String.raw`\input{a}`, files: { 'a.tex': String.raw`\input{"><script>__xss()</script>}` }, path: `${EVIL}/main.tex` },
  { text: String.raw`\input{a}`, files: { 'a.tex': String.raw`\input{a}` } },
  { text: String.raw`\input{x" onclick="__xss()}`, files: { 'x" onclick="__xss().tex': String.raw`\input{x" onclick="__xss()}` } },
  { text: String.raw`\includeonly{x}\include{javascript:__xss()}\include{data:text/html,<script>__xss()</script>}`, files: {} },
  { text: String.raw`\include{javascript:__xss()}`, files: { 'javascript:__xss().tex': String.raw`\include{javascript:__xss()}` } },
  { text: String.raw`\subimport{"><script>__xss()</script>/}{x}\import{javascript:}{x}`, files: {} },
  { text: String.raw`\subfile{s}`, files: { 's.tex': String.raw`\begin{document}<img src=x onerror=__xss()>\end{document}` } },
  { text: String.raw`\input <img/src=x/onerror=__xss()> \input ../../"><b>`, files: {} },
  // packages and classes of the repository's own (\usepackage, \documentclass): their text,
  // what they pass on to the preamble, their macros, their names
  { text: String.raw`\documentclass{evil}\usepackage{evil}\begin{document}\evil{} \Evil{x} \begin{thm}t\end{thm}\end{document}`, files: {
    'docs/evil.sty': String.raw`<script>__xss()</script>\newcommand\evil{<img src=x onerror=__xss()>}\NewDocumentCommand\Evil{o m}{\href{javascript:__xss()}{#2}}`
      + String.raw`\newtheorem{thm}{"><img src=x onerror=__xss()>}\RequirePackage{"><script>__xss()</script>}\makeatletter\def\@x{<b onclick=__xss()>}`,
    'docs/evil.cls': String.raw`\LoadClass{"><img src=x onerror=__xss()>}<img src=x onerror=__xss()>\renewcommand\section{<script>__xss()</script>}`,
  } },
  { text: String.raw`\usepackage[x"><script>__xss()</script>]{"><img src=x onerror=__xss()>}\begin{document}x\end{document}`, files: {
    'docs/"><img src=x onerror=__xss()>.sty': String.raw`\newcommand\x{<script>__xss()</script>}`,
  } },
  { text: String.raw`\usepackage{p}\begin{document}\begin{ev}[<img src=x onerror=__xss()>]{a}x\end{ev}\end{document}`, files: {
    'p.sty': String.raw`\NewDocumentEnvironment{ev}{o m}{\textbf{#1}<b onclick=__xss()>}{\emph{#2}}`,
  } },
  // a bibliography (src/bibtex.js): a .bib's fields, keys and names, the citations' tooltips, a
  // .bbl's text, the files' names
  ...['plain', 'alpha', 'plainnat'].map((style) => ({
    text: String.raw`\begin{document}\cite{x,"><b onclick=__xss()>}\citet{x}\citeauthor{y}\citeyear{x}\nocite{*}\bibliographystyle{${style}}\bibliography{refs,"><img src=x onerror=__xss()>}\end{document}`,
    files: { 'docs/refs.bib': String.raw`@string{e = "<script>__xss()</script>"}
@article{x, title = {<img src=x onerror=__xss()>}, author = {<b onclick=__xss()>, A. and B "><script>} # e, url = {javascript:__xss()},
  doi = {"><script>__xss()</script>}, journal = {<svg onload=__xss()>}, year = {"><img src=x onerror=__xss()>}}
@misc{y, author = {{\"o}"><img src=x onerror=__xss()> and others}, howpublished = {\href{javascript:__xss()}{x}}, url = {data:text/html,<script>__xss()</script>}}
@book{"><img src=x onerror=__xss()>, title = {\url{javascript:__xss()}}, eprint = {"><script>}, archiveprefix = {arXiv}}` },
  })),
  { text: String.raw`\begin{document}\cite{k}\bibliography{refs}\end{document}`, files: {
    'docs/main.bbl': String.raw`\begin{thebibliography}{1}\bibitem[{"><img src=x onerror=__xss()>(2020)}]{k}<script>__xss()</script> \doi{"><b onclick=__xss()>}\end{thebibliography}`,
    'docs/refs.bib': null,
  } },
];

// TikZ pictures (src/tikz.js draws them as SVG): node texts, options, colour and style names,
// node names, \tikz inline, \definecolor, \tikzset, what a picture includes.
export const TIKZ_VECTORS = [
  String.raw`\begin{tikzpicture}\node[draw] (a) {<img src=x onerror=__xss()>};\end{tikzpicture}`,
  String.raw`\begin{tikzpicture}\node {\href{javascript:__xss()}{x}} ;\node at (1,0) {\url{javascript:__xss()}};\end{tikzpicture}`,
  String.raw`\begin{tikzpicture}\draw[red" onload="__xss()] (0,0) -- (1,1);\node[fill=blue" onclick="__xss(), text=red;fill:url(javascript:__xss())] {x};\end{tikzpicture}`,
  String.raw`\begin{tikzpicture}[a"b/.style={draw}, "><script>__xss()</script>/.style={fill}]\node[a"b, "><script>__xss()</script>] (x" onclick="__xss()) {"><script>__xss()</script>};\end{tikzpicture}`,
  String.raw`\begin{tikzpicture}\node[state, initial, initial text={<svg onload=__xss()>}, label={above:<img src=x onerror=__xss()>}] (q) {$<script>__xss()</script>$};\path (q) edge[loop above] node {$\text{<b onclick=__xss()>}$} ();\end{tikzpicture}`,
  String.raw`\begin{tikzpicture}\draw[dash pattern=on 1pt" onclick="__xss() off 2pt, line width=1pt" onclick="__xss()] (0,0) -- (1,1) node[font=\small" onclick="__xss()] {x};\end{tikzpicture}`,
  String.raw`\definecolor{evil}{HTML}{" onload="__xss()}\colorlet{bad}{red" onclick="__xss()}\begin{tikzpicture}\draw[evil] (0,0) -- (1,0);\draw[bad] (0,0) -- (0,1);\end{tikzpicture}`,
  String.raw`\tikzset{x/.style={draw="><script>__xss()</script>}}\tikzstyle{y}=[fill=<img src=x onerror=__xss()>]\begin{tikzpicture}\node[x,y] {a};\draw (0,0) -- (1,1);\end{tikzpicture}`,
  String.raw`A \tikz[x" onclick="__xss()] \node[draw] {<script>__xss()</script>}; and \tikz{\draw[<img src=x onerror=__xss()>] (0,0) -- (1,0);} b.`,
  String.raw`\resizebox{0.5\textwidth" onload="__xss()}{!}{\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}}\scalebox{2" onclick="__xss()}{\begin{tikzpicture}\draw (0,0) -- (1,1);\end{tikzpicture}}`,
  String.raw`\begin{tikzpicture}\foreach \x in {<script>__xss()</script>, "><img src=x onerror=__xss()>} \node[draw] at (0,0) {\x};\end{tikzpicture}`,
];

// What tikz.js writes: its SVG's tags and attributes, and what their values may be (numbers,
// path data, its own classes, colours as #hex or currentColor), with nothing of the document's.
export const SVG_TAGS = new Set('svg path circle ellipse rect text tspan'.split(' '));
export const SVG_ATTRS = new Set(('class viewbox width height role aria-label data-jb-width d cx cy r rx ry x y dy fill stroke stroke-width '
  + 'stroke-dasharray stroke-linecap stroke-linejoin fill-opacity stroke-opacity font-size font-style font-weight font-family '
  + 'font-variant text-anchor transform').split(' '));

/**
 * `html` without the TikZ pictures latex.js drew (an <svg class="ltx-tikz…">), and what is wrong
 * with those: a tag or attribute not in the sets above, a value that is not a number, path data,
 * a class of its own or a colour, or markup in their texts.
 */
export function withoutOwnSvg(html) {
  const wrong = [];
  const rest = html.replace(/<svg class="ltx-tikz[\s\S]*?<\/svg>/g, (svg) => {
    for (let i = svg.indexOf('<'); i >= 0; i = svg.indexOf('<', i + 1)) {
      const m = svg.slice(i).match(/^<\/?([a-z]+)((?:\s+[a-z-]+="[^"<>]*")*)\s*\/?>/);
      if (!m) { wrong.push(`a stray < in a picture: ${svg.slice(i, i + 30)}`); continue; }
      if (!SVG_TAGS.has(m[1])) wrong.push(`tag <${m[1]}> in a picture`);
      for (const [, a, v] of m[2].matchAll(/\s([a-z-]+)="([^"]*)"/g)) {
        if (!SVG_ATTRS.has(a)) wrong.push(`attribute ${a} in a picture`);
        const ok = a === 'class' ? /^ltx-[\w-]+(?: ltx-[\w-]+)*$/.test(v)
          : a === 'aria-label' ? /^TikZ picture(?: \(partly drawn: \d+ parts? not read here\))?$/.test(v)
            : a === 'role' ? v === 'img'
              : a === 'transform' ? /^rotate\(-?[\d.]+ -?[\d.]+ -?[\d.]+\)$/.test(v)
                : /^(?:currentColor|none|#[0-9a-f]{6}|italic|bold|monospace|small-caps|middle|start|end|round|[-\d. MLCQAZ]*(?:em|%)?)$/.test(v);
        if (!ok) wrong.push(`${a}="${v}" in a picture`);
      }
    }
    return '';
  });
  return { rest, wrong };
}

// The MathML the page writes itself (texmath.js): its tags and attributes.
export const MATHML_TAGS = new Set(('math mi mn mo mtext mspace mrow msub msup msubsup munder mover munderover mfrac msqrt '
  + 'mroot mtable mtr mtd mphantom mpadded semantics annotation').split(' '));
export const MATHML_ATTRS = new Set(('encoding display lspace rspace stretchy largeop movablelimits fence symmetric minsize maxsize '
  + 'mathvariant accent accentunder linethickness displaystyle scriptlevel columnalign class width height depth').split(' '));

/**
 * `html` without the maths the page wrote (a <math> opening an element of class math or
 * jb-math, which texmath.js filled: nothing it holds came from the document unescaped), and
 * what is wrong with those, by `problems` (what is wrong with HTML) and the sets above.
 */
export function withoutOwnMath(html) {
  const wrong = [];
  const rest = html.replace(/(<(?:span|div)\b[^>]*\bclass="(?:jb-)?math\b[^"]*"[^>]*>)(<math[ >][\s\S]*?<\/math>)/g, (_, open, math) => {
    for (let i = math.indexOf('<'); i >= 0; i = math.indexOf('<', i + 1)) {
      const m = math.slice(i).match(/^<\/?([a-z]+)((?:\s+[a-z-]+="[^"<>]*")*)\s*\/?>/);
      if (!m) { wrong.push(`a stray < in maths: ${math.slice(i, i + 30)}`); continue; }
      if (!MATHML_TAGS.has(m[1])) wrong.push(`tag <${m[1]}> in maths`);
      for (const [, a, v] of m[2].matchAll(/\s([a-z-]+)="([^"]*)"/g)) {
        if (!MATHML_ATTRS.has(a)) wrong.push(`attribute ${a} in maths`);
        if (a === 'encoding' ? v !== 'application/x-tex' : !/^[\w .-]*$/.test(v)) wrong.push(`${a}="${v}" in maths`);
      }
    }
    return open;
  });
  return { rest, wrong };
}

