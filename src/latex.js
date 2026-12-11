// A LaTeX document (a .tex file) as HTML: a best-effort reading of the LaTeX an article, a
// report or a thesis chapter is written in, side by side with its source. No TeX engine (that
// would be a dependency): what is read is what such documents use, and the rest degrades —
// an unknown command shows its arguments' text (marked, its name in the tooltip), an unknown
// environment its content, a missing \end the rest of the document, a stray one a mark.
//
// Pure (no DOM), like markdown.js and jimbeamer.js: it runs in the render worker for a long
// document. Everything it writes is built here from escaped text, with tags and classes of
// its own; a URL the document gives passes markdown.js's safeUrl first, and the maths goes
// through texmath.js (which escapes too). Links and images are left relative, as the document
// wrote them: the page resolves them against the repository (fixRelative in src/ui/preview.js).
//
// How it reads:
//
// 1. prepare(): the source is read once for what TeX does before typesetting: comments are
//    taken out (each, with the newline it eats, as one GAP character, so that every line keeps
//    its number), the document's macros are defined and expanded (texmacros.js: \newcommand,
//    \def, \DeclareMathOperator …; and \newenvironment, here), while verbatim text (\verb,
//    verbatim, lstlisting, minted …) is left as it is. The files it includes (\input …, given
//    as opts.files) are read in place there, as TeX reads them (see "included files"), and
//    the packages of its own it loads, for their definitions (see "packages").
// 2. The braces and the \begin / \end that match are found, in one pass each.
// 3. The preamble gives the class, the language, the title, the theorems; the body is read
//    once, numbering as LaTeX numbers (sections, equations, figures, theorems, footnotes);
//    what refers forward (\ref, \cite, \tableofcontents) is left as a mark, filled in at the
//    end (LaTeX's second run).
//
// Every top-level block carries data-line (its first source line, 0-based), for scroll sync;
// one from an included file, the line of its \input, and its own file and line (data-file,
// data-file-line).
// Each step is linear in the text, nesting is capped (MAX_DEPTH), and a search that can fail
// (a `$` never closed) is not made again over the same text.

import { escapeHtml, safeUrl, ID_PREFIX, slugify } from './markdown.js';
import { texToMathML, mathRows } from './texmath.js';
import { expandMacros, definitionEnd, parseSpec, NO_VALUE, ERR_OPEN, ERR_CLOSE } from './texmacros.js';
import { highlight } from './highlight.js';
import { BABEL, WORDS, TEXT_SYMBOLS, TEXT_ACCENTS } from './latexwords.js';
import { bibliographyTex, bibStyle, texToText } from './bibtex.js';

const GAP = '\uE012'; // a line's end that TeX eats (after a comment, a definition, a macro)
const MARK_OPEN = '\uE010'; // a reference to fill in at the end: MARK_OPEN index MARK_CLOSE
const MARK_CLOSE = '\uE011';
const PRIVATE = /[\uE000-\uE01F]/g; // (the document's own are none of these)
const MAX_DEPTH = 48;
const OPT_SCAN = 4000; // how far an optional argument's `]` is looked for

// ---------------------------------------------------------------- what the commands are

const VERBATIM_ENVS = new Set(['verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'BVerbatim', 'LVerbatim', 'lstlisting', 'minted', 'alltt', 'comment', 'filecontents', 'filecontents*']);
const MATH_ENVS = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*', 'flalign', 'flalign*',
  'alignat', 'alignat*', 'eqnarray', 'eqnarray*', 'displaymath', 'math', 'dmath', 'dmath*']);
const ROW_ENVS = new Set(['align', 'gather', 'flalign', 'alignat', 'eqnarray']);
const TABLE_ENVS = new Set(['tabular', 'tabular*', 'tabularx', 'tabulary', 'longtable', 'longtable*', 'array', 'supertabular', 'xtabular', 'tblr', 'longtblr', 'NiceTabular']);
const LIST_ENVS = new Set(['itemize', 'enumerate', 'description', 'compactitem', 'compactenum', 'compactdesc', 'inparaenum', 'asparaenum', 'asparaitem', 'list', 'todolist']);
const FLOAT_ENVS = { figure: 'figure', 'figure*': 'figure', table: 'table', 'table*': 'table', wrapfigure: 'figure', wraptable: 'table', SCfigure: 'figure', SCtable: 'table', sidewaysfigure: 'figure', sidewaystable: 'table', algorithm: 'algorithm', listing: 'listing' };
const SUB_FLOATS = { subfigure: 'figure', subtable: 'table' };
const PICTURES = new Set(['tikzpicture', 'pgfpicture', 'picture', 'circuitikz', 'forest', 'pspicture', 'axis', 'scope', 'tikzcd', 'dot2tex', 'asy', 'mfpic']);
const QUOTES = new Set(['quote', 'quotation', 'verse']);
const ALIGNS = { center: 'center', flushleft: 'left', flushright: 'right', centering: 'center' };
// environments whose content is simply shown (what they would change on paper is not)
const PLAIN_ENVS = new Set(['document', 'otherlanguage', 'otherlanguage*', 'landscape', 'sloppypar', 'spacing', 'singlespace', 'onehalfspace',
  'doublespace', 'adjustbox', 'samepage', 'titlepage', 'small', 'footnotesize', 'scriptsize', 'large', 'Large', 'normalsize', 'tiny', 'huge', 'Huge', 'LARGE',
  'subequations', 'appendices', 'flushbottom', 'raggedright', 'RaggedRight', 'english', 'czech', 'slovak', 'refsection', 'refsegment', 'nofloat',
  'framed', 'mdframed', 'tcolorbox', 'shaded', 'leftbar', 'multicols', 'multicols*', 'minipage', 'frame', 'block', 'exampleblock', 'alertblock', 'columns', 'column']);
const THEOREM_GUESS = new Set('theorem lemma corollary proposition definition example remark conjecture claim fact observation note exercise problem assumption hypothesis notation question'.split(' '));
const UPRIGHT_GUESS = new Set('definition example remark note exercise problem notation question'.split(' '));

const LEVELS = { part: -1, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };
const HEADING_TAG = { part: 'h1', chapter: 'h1', section: 'h2', subsection: 'h3', subsubsection: 'h4', paragraph: 'h5', subparagraph: 'h6' };
const CHAPTER_CLASSES = /^(?:book|report|scrbook|scrreprt|memoir|thesis|amsbook|ctufit-thesis|fithesis\d*|thesis\w*|ut-thesis|elsbook)$/;

// \textbf{…} and the like: what they set (a style change) for their argument
const FORMATS = {
  textbf: { b: true }, textmd: { b: false }, textit: { i: true }, textsl: { i: true }, textup: { i: false }, emph: 'emph', textem: 'emph',
  texttt: { tt: true }, textsc: { sc: true }, textsf: { sf: true }, textrm: { tt: false, sf: false }, textnormal: 'normal',
  textsuperscript: 'sup', textsubscript: 'sub', underline: 'u', uline: 'u', uuline: 'u', uwave: 'u', sout: 's', xout: 's', st: 's',
  hl: 'mark', ul: 'u', so: null, caps: { sc: true }, mbox: null, hbox: null, text: null, textnormalfont: 'normal', fbox: 'box',
  framebox: 'box', boxed: 'box', makebox: null, parbox: null, ovalbox: 'box', doublebox: 'box', shadowbox: 'box', textcircled: null,
  emphasize: 'emph', alert: { b: true }, structure: null, enquote: 'enquote', uv: 'uv', foreignlanguage: null, textlatin: null, textenglish: null, textczech: null,
  phantom: 'phantom', hphantom: 'phantom', vphantom: 'drop', smash: null, centerline: null, leftline: null, rightline: null,
};
// {\bf …} and \bfseries …: declarations, to the end of the group
const DECLARATIONS = {
  bfseries: { b: true }, bf: { b: true }, mdseries: { b: false }, itshape: { i: true }, it: { i: true }, slshape: { i: true }, sl: { i: true },
  upshape: { i: false }, em: 'emph', ttfamily: { tt: true }, tt: { tt: true }, scshape: { sc: true }, sc: { sc: true },
  sffamily: { sf: true }, sf: { sf: true }, rmfamily: { sf: false, tt: false }, rm: { sf: false, tt: false }, normalfont: 'normal',
  tiny: { size: 's2' }, scriptsize: { size: 's2' }, footnotesize: { size: 's1' }, small: { size: 's1' }, normalsize: { size: '' },
  large: { size: 'l1' }, Large: { size: 'l2' }, LARGE: { size: 'l3' }, huge: { size: 'l3' }, Huge: { size: 'l3' },
  centering: { align: 'center' }, raggedright: { align: 'left' }, raggedleft: { align: 'right' }, RaggedRight: { align: 'left' }, RaggedLeft: { align: 'right' },
};
// colours a document may name: shown in the page's own (readable in both themes)
const COLOURS = {
  red: 'red', darkred: 'red', maroon: 'red', blue: 'blue', darkblue: 'blue', navy: 'blue', cyan: 'blue', teal: 'green', green: 'green',
  darkgreen: 'green', olive: 'green', orange: 'orange', brown: 'orange', violet: 'violet', purple: 'violet', magenta: 'violet',
  gray: 'grey', grey: 'grey', darkgray: 'grey', lightgray: 'grey',
};
// commands that change nothing the page shows: [their arguments: o optional, m mandatory, s a star]
const IGNORED = {
  vspace: 'sm', hspace: 'sm', addvspace: 'm', vskip: '', hskip: '', kern: '', noindent: '', indent: '', clearpage: '', cleardoublepage: '',
  newpage: '', pagebreak: 'o', nopagebreak: 'o', linebreak: 'o', nolinebreak: 'o', smallskip: '', medskip: '', bigskip: '', vfill: '', vfil: '',
  hfil: '', hfilll: '', par: '', protect: '', relax: '', FloatBarrier: '', pagestyle: 'm', thispagestyle: 'm', pagenumbering: 'm', setlength: 'mm',
  addtolength: 'mm', settowidth: 'mm', linespread: 'm', frenchspacing: '', nonfrenchspacing: '', sloppy: '', fussy: '', raggedbottom: '',
  flushbottom: '', hyphenation: 'm', enlargethispage: 'sm', allowbreak: '', usetikzlibrary: 'm', tikzset: 'm', pgfplotsset: 'm', definecolor: 'mmm',
  colorlet: 'mm', lstset: 'm', setminted: 'om', usemintedstyle: 'm', hypersetup: 'm', geometry: 'm', makeatletter: '', makeatother: '', bibliographystyle: 'm',
  addbibresource: 'om', nocite: 'm', newcounter: 'mo', setcounter: 'mm', addtocounter: 'mm', stepcounter: 'm', refstepcounter: 'm', newlength: 'm',
  captionsetup: 'om', setkeys: 'mm', DeclareGraphicsExtensions: 'm', urlstyle: 'm', onehalfspacing: '', doublespacing: '', singlespacing: '',
  setstretch: 'm', newline: '', newpage: '', strut: '', mathstrut: '', leavevmode: '', null: '', ignorespaces: '', unskip: '', xspace: '',
  index: 'm', glossary: 'm', markboth: 'mm', markright: 'm', fancyhf: 'o', fancyhead: 'om', fancyfoot: 'om', lhead: 'm', chead: 'm', rhead: 'm',
  lfoot: 'm', cfoot: 'm', rfoot: 'm', renewcommand: '', theoremstyle: 'm', DeclareUnicodeCharacter: 'mm', pdfbookmark: 'omm',
  phantomsection: '', looseness: '', tolerance: '', emergencystretch: '', parindent: '', parskip: '', baselineskip: '', columnsep: '',
  selectlanguage: 'm', hyphenpenalty: '', widowpenalty: '', clubpenalty: '', vfilll: '', break: '', penalty: '', resetcounter: 'm',
  includeonly: 'm', listfiles: '', nofiles: '', makeindex: '', printindex: '', makeglossaries: '', printglossaries: '', printglossary: 'o',
  acrodef: 'mm', newacronym: 'mmm', newglossaryentry: 'mm', loadglsentries: 'm', setuptoc: 'mm', KOMAoptions: 'm', setkomafont: 'mm',
  addtokomafont: 'mm', titleformat: 'omoommo', titlespacing: 'smmmmo', setlist: 'om', newlist: 'mmm', setenumerate: 'm', setitemize: 'm',
  newgeometry: 'm', restoregeometry: '', newcolumntype: 'mom', arraystretch: '', tabcolsep: '',
  sisetup: 'm', graphicspath: 'm', author: 'om', title: 'om', date: 'om', thanks: 'm', documentclass: 'om', usepackage: 'om', RequirePackage: 'om',
  numberwithin: 'omm', counterwithin: 'smm', counterwithout: 'smm', newtheorem: 'smom', newtheoremstyle: 'mmmmmmmmm', declaretheorem: 'om', setdefaultlanguage: 'om',
  setmainlanguage: 'om', setotherlanguage: 'om', setotherlanguages: 'm', setmainfont: 'om', setsansfont: 'om', setmonofont: 'om', setmathfont: 'om',
  newfontfamily: 'mom', defaultfontfeatures: 'm', newtcolorbox: 'momm', tcbuselibrary: 'm', crefname: 'mmm', Crefname: 'mmm', crefformat: 'mm',
  newsiamthm: 'mm', AtBeginDocument: 'm', AtEndDocument: 'm', pretolerance: '', interfootnotelinepenalty: '', bibpunct: 'ommmmmm',
  setcitestyle: 'm', DeclareFieldFormat: 'omm', algrenewcommand: 'mm', algnewcommand: 'mm', floatname: 'mm', floatstyle: 'm', restylefloat: 'm',
  newfloat: 'mmmo', vbox: 'm', vtop: 'm', clubpenalties: '', displaywidowpenalty: '', rule: 'omm',
  hrule: '', vrule: '', hline: '', cline: 'm', toprule: 'o', midrule: 'o', bottomrule: 'o', cmidrule: 'om', addlinespace: 'o', specialrule: 'mmm',
  noalign: 'm', rowcolor: 'om', cellcolor: 'om', columncolor: 'om', arrayrulecolor: 'om', qedhere: '', nolinenumbers: '', linenumbers: 'o',
  listoftodos: 'o', todo: 'om', missingfigure: 'om', marginnote: 'om', footnotesep: '', abovecaptionskip: '', belowcaptionskip: '',
  newblock: '', centerfloat: '', hfill: '', dotfill: '', hrulefill: '', stretch: 'm', fill: '', topskip: '', textheight: '', textwidth: '', linewidth: '',
};
const IGNORED_SPACES = { hfill: ' ', dotfill: ' … ', hrulefill: ' — ', quad: ' ', qquad: '  ' };
const SYMBOLS = {
  ...TEXT_SYMBOLS, slash: '/', textasteriskcentered: '∗', textperiodcentered: '·', textvisiblespace: '␣', textquotedbl: '"', textsection: '§',
  textparagraph: '¶', guillemotleft: '«', guillemotright: '»', guilsinglleft: '‹', guilsinglright: '›', quotedblbase: '„', quotesinglbase: '‚',
  textexclamdown: '¡', textquestiondown: '¿', textonehalf: '½', textonequarter: '¼', textthreequarters: '¾', texttimes: '×', textdiv: '÷',
  textminus: '−', textpm: '±', textmu: 'µ', textohm: 'Ω', textcelsius: '℃', textperthousand: '‰', textnumero: '№', textestimated: '℮',
  textyen: '¥', textcent: '¢', textdollar: '$', textsterling: '£', texteuro: '€', textlbrackdbl: '⟦', textrbrackdbl: '⟧', dh: 'ð', DH: 'Ð',
  th: 'þ', TH: 'Þ', ng: 'ŋ', NG: 'Ŋ', dj: 'đ', DJ: 'Đ', LaTeXe: 'LaTeX 2ε', XeLaTeX: 'XeLaTeX', LuaLaTeX: 'LuaLaTeX', BibTeX: 'BibTeX', pdfLaTeX: 'pdfLaTeX',
  pdfTeX: 'pdfTeX', AmS: 'AMS', AmSTeX: 'AMS-TeX', ConTeXt: 'ConTeXt', ldotp: '.', cdots: '⋯', textsuperscripttwo: '²', iff: '⟺', smiley: '☺',
  ding: '', newline2: '', nobreakspace: ' ', space: ' ', enskip: ' ', thinspace: ' ', negthinspace: '', hairspace: ' ',
  textcompwordmark: '', textellipsis: '…', dots: '…', ldots: '…', eg: 'e.g.', ie: 'i.e.', etal: 'et al.', etc: 'etc.', cf: 'cf.', vs: 'vs.',
};
// a symbol given by a command with an argument: \ding{…} and the like show nothing useful here
const NAMED_LANG = { czech: 'cs', slovak: 'sk', english: 'en', american: 'en', british: 'en', USenglish: 'en', UKenglish: 'en' };

const ENUM_STYLES = [['1', '.'], ['a', '(', ')'], ['i', '.'], ['A', '.']];
const ITEM_MARKS = ['•', '–', '∗', '·'];
const THANKS_MARKS = ['*', '†', '‡', '§', '¶', '‖', '**', '††', '‡‡'];

// ---------------------------------------------------------------- small helpers

// (U+E013 is `@` where @ is a letter: in a package, or after \makeatletter; see atLetters)
const isLetter = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 0xE013;
const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function roman(n) {
  let out = '';
  for (const [v, s] of ROMAN) while (n >= v && out.length < 40) { out += s; n -= v; }
  return out;
}
function alpha(n) {
  if (n <= 0) return String(n);
  let out = '';
  while (n > 0 && out.length < 8) { n--; out = String.fromCharCode(97 + (n % 26)) + out; n = Math.floor(n / 26); }
  return out;
}
const FORMATTERS = {
  arabic: (n) => String(n), roman, Roman: (n) => roman(n).toUpperCase(), alph: alpha, Alph: (n) => alpha(n).toUpperCase(),
  fnsymbol: (n) => THANKS_MARKS[(n - 1) % THANKS_MARKS.length] ?? String(n),
};

/** An id the document's text makes (a label's, a heading's), as the page keeps it: prefixed. */
const idOf = (kind, key) => `${ID_PREFIX}ltx-${kind}-${String(key).trim().replace(/\s+/g, '-')}`;
/** A link to an id of idOf(). */
const hrefOf = (id) => `#${encodeURIComponent(id.slice(ID_PREFIX.length))}`;
const stripTags = (html) => html.replace(/<[^>]*>/g, '');
/** escapeHtml's text back (for a tooltip, which is escaped again). */
const unescapeHtml = (s) => s.replace(/&(lt|gt|quot|#39|amp);/g, (m, e) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' }[e]));

// LaTeX's counters: each a value, the counter it is reset by (and numbered within, when
// `prefix`), and how it is written.
class Counters {
  constructor() { this.map = new Map(); }

  def(name, within = null, { prefix = !!within, fmt = 'arabic' } = {}) {
    this.map.set(name, { v: 0, within, prefix, fmt });
  }

  has(name) { return this.map.has(name); }

  get(name) {
    let c = this.map.get(name);
    if (!c) { this.def(name); c = this.map.get(name); }
    return c;
  }

  reset(name, seen = 0) {
    if (seen > 20) return;
    for (const [n, c] of this.map) {
      if (c.within === name) { c.v = 0; this.reset(n, seen + 1); }
    }
  }

  step(name) {
    this.get(name).v++;
    this.reset(name);
  }

  set(name, v) {
    this.get(name).v = v;
  }

  the(name, seen = 0) {
    const c = this.get(name);
    const own = (FORMATTERS[c.fmt] || FORMATTERS.arabic)(c.v);
    return c.prefix && c.within && seen < 8 ? `${this.the(c.within, seen + 1)}.${own}` : own;
  }
}

// ---------------------------------------------------------------- 1. prepare

/**
 * The source as TeX would read it before typesetting (see the head of this file): comments
 * out, the document's definitions made (into `macros`, `envs`) and its macros expanded, every
 * line's end kept ('\n', or a GAP where one was eaten). `verb`: where verbatim text is, as
 * [from, to) of the result, sorted.
 */
function prepare(source, macros, envs, inc = null) {
  const out = [];
  let len = 0;
  const verb = [];
  let mute = 0; // within a package: nothing is put out
  let atOn = false; // whether @ is a letter (see atLetters)
  const emit = (s) => { if (s && !mute) { out.push(s); len += s.length; } };
  /** Put out even in a package (\newtheorem …, for the preamble): on one line. */
  const pass = (s) => { if (mute) { mute--; emit(s.replace(/[\n\uE012]/g, ' ')); mute++; } else emit(s); };
  const st = inc && includeState(inc);
  run(source, st && { path: null, dir: st.mainDir, stack: [], depth: 0, top: null, lineOf: lineCounter(source, 0) });
  return { text: out.join(''), verb, inc: st };

  // one file's text: the main file's, or an included one's (`frame`: which, see include())
  function run(src, frame) {
    if (atOn || src.includes('\\makeatletter')) src = atLetters(src, atOn);
    const n = src.length;
    const lines = (a, b) => { let k = 0; for (let j = src.indexOf('\n', a); j >= 0 && j < b; j = src.indexOf('\n', j + 1)) k++; return k; };
    const special = /[\\%]/g;
    let i = 0;
    while (i < n) {
      special.lastIndex = i;
      const m = special.exec(src);
      if (!m) { emit(src.slice(i)); break; }
      emit(src.slice(i, m.index));
      i = m.index;
      if (src[i] === '%') {
        // a comment, the line's end and the next line's indentation with it
        let e = src.indexOf('\n', i);
        if (e < 0) { i = n; break; }
        e++;
        while (src[e] === ' ' || src[e] === '\t') e++;
        emit(GAP);
        i = e;
        continue;
      }
      // a control sequence
      let j = i + 1;
      while (j < n && isLetter(src.charCodeAt(j))) j++;
      if (j === i + 1) { emit(src.slice(i, i + 2)); i += 2; continue; } // \%, \\, \{ …
      const name = src.slice(i + 1, j);
      if (name === 'makeatletter') atOn = true;
      else if (name === 'makeatother') atOn = false;
      if (name === 'verb' || name === 'lstinline' || name === 'mintinline' || name === 'Verb') {
        const e = verbEnd(src, j, name);
        if (e) {
          emit(src.slice(i, e.from));
          if (!mute) verb.push([len, len + (e.to - e.from)]);
          emit(src.slice(e.from, e.end));
          i = e.end;
          continue;
        }
      }
      if (name === 'url' || name === 'href' || name === 'path') {
        // a URL's % and # are its own
        let k = j;
        while (src[k] === ' ') k++;
        if (src[k] === '{') {
          const e = rawGroupEnd(src, k);
          if (e > 0) { emit(src.slice(i, e)); i = e; continue; }
        }
      }
      if (name === 'begin') {
        const env = /^\s*\{([^{}\n]*)\}/.exec(src.slice(j, j + 80));
        const nm = env && env[1].trim();
        if (nm && VERBATIM_ENVS.has(nm)) {
          let k = j + env[0].length;
          if (nm === 'lstlisting' || nm === 'Verbatim' || nm === 'minted' || nm === 'BVerbatim' || nm === 'LVerbatim') {
            // options and (minted) the language, on the \begin's line
            const o = /^[ \t]*\[[^\]\n]*\]/.exec(src.slice(k, k + 2000));
            if (o) k += o[0].length;
            if (nm === 'minted') {
              const l = /^[ \t]*\{[^{}\n]*\}/.exec(src.slice(k, k + 200));
              if (l) k += l[0].length;
            }
          }
          const close = `\\end{${nm}}`;
          let end = src.indexOf(close, k);
          if (end < 0) end = n;
          if (nm === 'comment') {
            // not shown at all: only its lines are kept
            emit('{}' + GAP.repeat(lines(i, end)));
            i = Math.min(n, end + close.length);
            continue;
          }
          emit(src.slice(i, k));
          if (!mute) verb.push([len, len + (end - k)]);
          emit(src.slice(k, end));
          i = end;
          if (end < n) { emit(close); i += close.length; }
          continue;
        }
        if (nm && envs.has(nm)) {
          const e = expandEnvBegin(src, j + env[0].length, envs.get(nm), macros);
          emit(e.text + GAP.repeat(lines(i, e.end)));
          i = e.end;
          continue;
        }
      }
      if (name === 'end') {
        const env = /^\s*\{([^{}\n]*)\}/.exec(src.slice(j, j + 80));
        const nm = env && env[1].trim();
        if (nm && envs.has(nm)) {
          emit(flatten(expandSafe(envEnd(envs.get(nm)), macros)) + GAP.repeat(lines(i, j + env[0].length)));
          i = j + env[0].length;
          continue;
        }
      }
      if (DEFINITION.test(name)) {
        const at = name === 'DeclareRobustCommand' ? null : i;
        const e = at === null ? robustEnd(src, i, j) : definitionEnd(src, i);
        if (e > 0) {
          const def = src.slice(i, e);
          // (a package's of what the reader does itself: not made)
          const dn = mute && definedName(def);
          if (!(dn && (RESERVED.has(dn) || RESERVED_THE.test(dn)))) {
            try {
              expandMacros(at === null ? `\\newcommand${src.slice(j, e)}` : def, macros, { collect: true });
            } catch { /* (a definition it cannot read: none) */ }
          }
          emit('{}' + GAP.repeat(lines(i, e)));
          i = e;
          continue;
        }
      }
      if (name === 'newif') {
        // \newif\iffoo: \footrue and \foofalse (which do nothing here)
        const m = /^[ \t]*\\if([A-Za-z\uE013]+)/.exec(src.slice(j, j + 100));
        if (m) {
          for (const v of ['true', 'false']) if (!macros.has(m[1] + v)) macros.set(m[1] + v, { nargs: 0, default: null, body: '' });
          emit('{}');
          i = j + m[0].length;
          continue;
        }
      }
      if (ENVIRONMENT_DEFINITION.test(name)) {
        const e = name.endsWith('DocumentEnvironment') ? documentEnvironment(src, j) : environmentDefinition(src, j);
        if (e) {
          const keep = name.startsWith('Provide') || name === 'provideenvironment' ? !envs.has(e.name) : true;
          if (keep && !(mute && KNOWN_ENVS.has(e.name))) envs.set(e.name, e);
          emit('{}' + GAP.repeat(lines(i, e.stop)));
          i = e.stop;
          continue;
        }
      }
      if (st && name === 'includeonly' && !frame.depth) {
        // the \include's to read (the others contribute nothing); the command itself shows nothing
        let k = j;
        while (src[k] === ' ' || src[k] === '\t') k++;
        const e = src[k] === '{' ? rawGroupEnd(src, k) : -1;
        if (e > 0) {
          st.includeOnly = new Set(src.slice(k + 1, e - 1).split(',').map((x) => x.trim()).filter(Boolean)
            .map((x) => joinTex(st.mainDir, x)).filter(Boolean).map((x) => x.replace(/\.tex$/i, '')));
        }
      }
      if (st && Object.hasOwn(PACKAGES, name) && !macros.has(name)) {
        const e = packages(src, i, j, name, frame);
        if (e > 0) { i = e; continue; }
      }
      if (mute && Object.hasOwn(PASSED, name)) {
        const e = rawArgsEnd(src, j, PASSED[name]);
        pass(src.slice(i, e).replace(/(^|[^\\])%[^\n]*\n?/g, '$1'));
        i = e;
        continue;
      }
      if (st && !mute && Object.hasOwn(BIB_COMMANDS, name) && !macros.has(name)) {
        const e = bibFiles(src, j, name);
        if (e > 0) { emit(src.slice(i, e)); i = e; continue; }
      }
      if (st && Object.hasOwn(INCLUDES, name) && !macros.has(name)) {
        const e = include(src, i, j, name, frame);
        if (e > 0) { i = e; continue; }
      }
      const entry = macros.get(name);
      if (entry) {
        const e = callEnd(src, j, entry);
        let exp = flatten(expandSafe(src.slice(i, e.args), macros));
        // a control word at its end stays apart from a letter after it
        if (/\\[A-Za-z]+$/.test(exp) && isLetter(src.charCodeAt(e.end))) exp += ' ';
        emit(exp + GAP.repeat(lines(i, e.end)));
        i = e.end;
        continue;
      }
      emit(src.slice(i, j));
      i = j;
    }
  }

  /**
   * \input or its kin at src[i] (its name ends at j), in `frame`'s file: the file it names read
   * in its place (run), or the command left for the reader with what became of it (st.status:
   * loading, missing …). Returns where the command ends; 0 if it is none this reads (a name a
   * macro makes, a broken argument): the reader shows it as a link then, as without the files.
   */
  function include(src, i, j, name, frame) {
    const how = INCLUDES[name];
    let k = j;
    if (how.dir && src[k] === '*') k++;
    const arg = () => {
      while (src[k] === ' ' || src[k] === '\t') k++;
      if (src[k] !== '{') return null;
      const e = rawGroupEnd(src, k);
      if (e < 0) return null;
      let v = src.slice(k + 1, e - 1);
      k = e;
      if (v.includes('\\')) v = flatten(expandSafe(v, macros));
      v = v.replace(//g, '').trim().replace(/^"(.*)"$/, '$1').trim();
      return /[\\{}%\n]/.test(v) ? null : v;
    };
    let dirArg = '';
    if (how.dir) {
      dirArg = arg();
      if (dirArg === null) return 0;
    }
    let f;
    if (name === 'input' && !/^[ \t]*\{/.test(src.slice(k, k + 200))) {
      // TeX's own \input file (its name up to a space)
      const m = /^[ \t]*([^\s{}\\%]+) ?/.exec(src.slice(k, k + 300));
      if (!m) return 0;
      f = m[1].replace(/^"(.*)"$/, '$1');
      k += m[0].length;
    } else {
      f = arg();
    }
    if (!f) return 0;
    const label = src.slice(i, k).replace(//g, '').replace(/\s+/g, ' ').trim();
    // where it is looked for: next to the main file (TeX's directory), or in the import's
    let dirs = [frame.dir, st.mainDir];
    let childDir = frame.dir;
    if (how.dir) {
      childDir = joinTex(how.dir === 'sub' ? frame.dir : st.mainDir, dirArg);
      dirs = childDir === null ? [] : [childDir];
    }
    const cands = texCandidates(dirs, f);
    const note = (kind, path) => {
      if (!mute) st.status.set(len, { kind, path, label, end: len + name.length + 1 });
      emit(`\\${name}`);
      return k;
    };
    if (!cands.length) return note('outside', f);
    if (name === 'include' && st.includeOnly && !cands.some((c) => st.includeOnly.has(c.replace(/\.tex$/i, '')))) return note('excluded', cands[0]);
    let pick = null;
    let found = 'missing';
    for (const c of cands) {
      const v = st.get(c);
      if (v === undefined) {
        st.needs.add(c);
        found = 'loading';
        continue;
      }
      if (v === null) {
        // (no such file, as TeX tries it: \input{fig.tikz} is fig.tikz.tex first; what this
        // rendering relies on, for the next to be given too)
        st.used.add(c);
        continue;
      }
      if (found === 'loading') break; // (one before it, not known yet, may be the one)
      pick = c;
      found = typeof v === 'string' ? 'ok' : 'failed';
      break;
    }
    if (found !== 'ok') return note(found, pick ?? cands.find((c) => st.get(c) === undefined) ?? cands[0]);
    if (pick === st.mainPath || frame.stack.includes(pick)) return note('cycle', pick);
    if (frame.depth >= MAX_INCLUDE_DEPTH) return note('deep', pick);
    const text = cleanSource(st.get(pick));
    if (++st.count > MAX_INCLUDES || (st.chars += text.length) > MAX_INCLUDED) return note('toomuch', pick);
    st.used.add(pick);
    const body = docBody(text);
    const top = frame.top ?? frame.lineOf(i);
    if (how.page) emit('\\par ');
    if (!mute) st.segments.push({ from: len, file: pick, line0: body.line0, top });
    // (a package's text, \input as a file: read with @ a letter, as TeX reads it from \usepackage)
    const saveAt = atOn;
    if (/\.(?:sty|cls)$/i.test(pick)) atOn = true;
    run(body.text, { path: pick, dir: childDir, stack: [...frame.stack, pick], depth: frame.depth + 1, top, lineOf: lineCounter(body.text, body.line0) });
    if (/\.(?:sty|cls)$/i.test(pick)) atOn = saveAt;
    // (the line's end TeX reads at a file's end: a space)
    if (!body.text.endsWith('\n')) emit(' ');
    if (how.page) emit('\\par ');
    if (!mute) st.segments.push({ from: len, file: frame.path, line0: frame.lineOf(k), top: frame.top });
    return k;
  }

  /**
   * \bibliography{a,b} (\addbibresource[…]{a.bib}) whose name ends at src[j]: the .bib files it
   * names, as the main file's directory has them (BibTeX's), noted in st.bib with what became of
   * each (read, loading, missing …), and for \bibliography, the main file's .bbl (BibTeX's
   * output, if the repository has it: asked for as a package is). Returns where it ends; 0 if it
   * cannot be read.
   */
  function bibFiles(src, j, name) {
    const n = src.length;
    let k = j;
    const ws = () => { while (k < n && /[ \t\n\uE012]/.test(src[k])) k++; };
    ws();
    if (name !== 'bibliography' && src[k] === '[') {
      const e = src.indexOf(']', k);
      if (e < 0 || e - k > OPT_SCAN) return 0;
      k = e + 1;
      ws();
    }
    if (src[k] !== '{') return 0;
    const e = rawGroupEnd(src, k);
    if (e < 0) return 0;
    const bib = (st.bib ??= { files: [], texts: [], bbl: null, bblPath: null });
    for (const raw of src.slice(k + 1, e - 1).split(',')) {
      const f = raw.replace(/\uE012/g, '').trim();
      if (!f || /[\\{}%\n]/.test(f) || f.length > 300 || bib.files.length >= 64) continue;
      const file = name === 'bibliography' && !/\.bib$/i.test(f) ? `${f}.bib` : f;
      // (a web address, biblatex's location=remote: not the repository's)
      const path = /^[a-z][a-z0-9+.-]*:/i.test(f) ? null : joinTex(st.mainDir, file);
      if (path !== null && bib.files.some((x) => x.path === path)) continue;
      const entry = { name: file, path, state: 'outside' };
      bib.files.push(entry);
      if (path === null) continue;
      const v = st.get(path);
      if (v === undefined) { st.needs.add(path); entry.state = 'loading'; } else if (v === null) entry.state = 'missing';
      else if (v === false) entry.state = 'failed';
      else {
        entry.state = 'ok';
        st.used.add(path);
        bib.texts.push(cleanSource(v));
      }
    }
    if (name === 'bibliography' && st.mainPath && bib.bblPath === null) {
      const bbl = `${st.mainPath.replace(/\.tex$/i, '')}.bbl`;
      bib.bblPath = bbl;
      const v = st.get(bbl);
      if (v === undefined) st.packages.add(bbl);
      else if (typeof v === 'string') {
        bib.bbl = cleanSource(v);
        st.used.add(bbl);
      }
    }
    return e;
  }

  /**
   * \usepackage and its kin at src[i] (its name ends at j), in `frame`'s file (see "packages"):
   * the command put out as it is (for the reader: babel's language …), and each package of the
   * repository's that it names read in its place, put out muted. Returns where it ends; 0 if it
   * cannot be read (the reader skips it then).
   */
  function packages(src, i, j, name, frame) {
    const ext = PACKAGES[name];
    const n = src.length;
    let k = j;
    const ws = () => { while (k < n && /[ \t\n\uE012]/.test(src[k])) k++; };
    ws();
    if (src[k] === '[') {
      const e = src.indexOf(']', k);
      if (e < 0 || e - k > OPT_SCAN) return 0;
      k = e + 1;
      ws();
    }
    if (src[k] !== '{') return 0;
    const e = rawGroupEnd(src, k);
    if (e < 0) return 0;
    const list = src.slice(k + 1, e - 1).replace(/%[^\n]*/g, '');
    k = e;
    // (a date it asks for: \usepackage{x}[2020/01/01])
    const d = /^[ \t]*\[[^\]\n]{0,40}\]/.exec(src.slice(k, k + 50));
    if (d) k += d[0].length;
    // the command, for the reader (its comments out, each with its line's end, as GAP)
    const cmd = src.slice(i, k).replace(/(^|[^\\])%[^\n]*\n[ \t]*/g, `$1${GAP}`);
    if (!name.startsWith('LoadClass')) pass(cmd);
    else emit(GAP.repeat((src.slice(i, k).match(/\n/g) || []).length));
    for (const raw of list.split(',')) {
      const p = raw.trim();
      if (!/^[\w.\-/]+$/.test(p) || p.length > 200) continue;
      const file = /\.(?:sty|cls)$/i.test(p) ? p : `${p}.${ext}`;
      if (STANDARD.has(p) || st.loaded.has(file)) {
        if (name.startsWith('LoadClass')) st.baseClass ??= p;
        continue;
      }
      const cands = [...new Set([st.mainDir, ''].map((dir) => joinTex(dir, file)).filter(Boolean))];
      let pick = null;
      for (const c of cands) {
        const v = st.get(c);
        if (v === undefined) { st.packages.add(c); continue; }
        if (v === null) continue;
        if (typeof v === 'string') pick = c;
        break;
      }
      if (!pick) {
        if (name.startsWith('LoadClass')) st.baseClass ??= p;
        continue;
      }
      if (frame.depth >= MAX_INCLUDE_DEPTH || frame.stack.includes(pick)) continue;
      const text = cleanSource(st.get(pick));
      if (++st.count > MAX_INCLUDES || (st.chars += text.length) > MAX_INCLUDED) continue;
      st.loaded.add(file);
      st.used.add(pick);
      const saveAt = atOn;
      atOn = true;
      mute++;
      run(text, { path: pick, dir: frame.dir, stack: [...frame.stack, pick], depth: frame.depth + 1, top: frame.top ?? frame.lineOf(i), lineOf: lineCounter(text, 0) });
      mute--;
      atOn = saveAt;
    }
    return k;
  }
}

// ---------------------------------------------------------------- included files
//
// \input{f}, \include{f} (with the page break it makes; \includeonly{a,b} in the preamble
// leaves the others out), \subfile{f} (the subfiles package: its document's body), \import{dir}
// {f} and \subimport{dir}{f} (the import package) and their -from kin, and TeX's own \input f:
// the file is read in the command's place, before anything else (prepare()), so that numbers,
// labels, references, the contents and macros run through them all as in one file. Their texts
// are the caller's (opts.files, by their paths in the repository); what it does not have yet,
// or that is missing, shows as a box in the command's place. Paths as TeX finds them: from the
// main file's directory (TeX's), whatever file the command is in; within an \import, from the
// import's directory first; \subimport's from the current one; `.tex` added to a name without
// it; never above the repository's root.

// the definitions prepare() makes (texmacros.js), and the environments'
const DEFINITION = /^(?:newcommand|renewcommand|providecommand|DeclareMathOperator|[gex]?def|let|DeclareRobustCommand|newcommandx|(?:New|Renew|Provide|Declare)(?:Expandable)?DocumentCommand)$/;
const ENVIRONMENT_DEFINITION = /^(?:(?:new|renew|provide)environment|(?:New|Renew|Provide|Declare)DocumentEnvironment)$/;

const INCLUDES = {
  input: {}, include: { page: true }, subfile: {},
  import: { dir: 'main' }, inputfrom: { dir: 'main' }, includefrom: { dir: 'main', page: true },
  subimport: { dir: 'sub' }, subinputfrom: { dir: 'sub' }, subincludefrom: { dir: 'sub', page: true },
};
// the commands that name a bibliography's .bib files (see bibFiles in prepare())
const BIB_COMMANDS = { bibliography: true, addbibresource: true, addglobalbib: true, addsectionbib: true };
const MAX_INCLUDE_DEPTH = 16; // files within files (TeX allows some 15)
// \usepackage and its kin: a package (or class) of the repository's own is read for its
// definitions (see "packages")
const PACKAGES = { usepackage: 'sty', RequirePackage: 'sty', RequirePackageWithOptions: 'sty', documentclass: 'cls', LoadClass: 'cls', LoadClassWithOptions: 'cls' };
const MAX_INCLUDES = 2000; // files read, all told (the same one twice counts twice)
const MAX_INCLUDED = 16e6; // characters read from them, all told

// ---------------------------------------------------------------- packages
//
// \usepackage{a,b} (\RequirePackage, \documentclass, \LoadClass) of a package or class the
// repository has (a.sty, mythesis.cls: next to the main file, as TeX finds it, or at the
// repository's root) reads it in the command's place, once, for its definitions: its text
// shows nothing (a package typesets nothing), only \newtheorem and its kin and the packages it
// loads are passed on to the preamble. As TeX reads a package, `@` is a letter in it. Its
// definitions of what this reader does itself (\section, \maketitle, \thesection, the
// abstract …: a class's layout) are not made. A standard package (amsmath) is none of the
// repository's: whether a package is one is the caller's to say (opts.files: its text, or no
// entry), the paths it may be at are reported as `packages`, not as `needs`. A class's
// \LoadClass{report} of a standard class gives the document that class's headings.

// standard classes and packages, never looked for in the repository
const STANDARD = new Set(('article report book letter slides proc minimal amsart amsbook amsproc memoir scrartcl scrreprt scrbook scrlttr2 '
  + 'beamer standalone subfiles extarticle extreport extbook revtex4-1 revtex4-2 llncs IEEEtran acmart elsarticle '
  + 'amsmath amssymb amsthm amsfonts graphicx graphics hyperref xcolor color geometry babel inputenc fontenc lmodern xspace booktabs '
  + 'tikz pgf pgfplots listings url cleveref natbib biblatex enumitem caption subcaption float fancyhdr mathtools xparse ifthen '
  + 'etoolbox kvoptions calc array tabularx multirow microtype csquotes siunitx algorithm algorithmic algorithm2e algpseudocode '
  + 'minted verbatim setspace titlesec tocloft appendix pdfpages wrapfig lipsum todonotes polyglossia fontspec unicode-math '
  + 'textcomp times mathptmx xstring tcolorbox thmtools bm braket physics stmaryrd mathrsfs dsfont bbm amsbsy amscd '
  + 'longtable makecell threeparttable dcolumn rotating pdflscape afterpage placeins subfig epstopdf svg import import '
  + 'lineno hyphenat ragged2e changepage parskip indentfirst footmisc nomencl glossaries acronym makeidx imakeidx ifpdf ifxetex '
  + 'iftex xifthen keyval pgfkeys environ comment fancyvrb upquote alltt mdframed framed soul ulem cancel nicefrac xfrac '
  + 'chngcntr totcount refcount lastpage zref nameref varioref bookmark doi tabu tabularray nicematrix colortbl xltabular '
  + 'pifont marvosym wasysym fontawesome fontawesome5 eurosym upgreek mathabx txfonts pxfonts newtxtext newtxmath libertine '
  + 'cmap ucs luatextra luacode shellesc letltxmacro xpatch regexpatch expl3 l3keys2e').split(' '));

// what this reader does itself: a package's (a class's) definition of it is not made
const RESERVED = new Set([...Object.keys(LEVELS), ...Object.keys(FORMATS), ...Object.keys(DECLARATIONS), ...Object.keys(IGNORED),
  ...Object.keys(SYMBOLS), ...('begin end item bibitem par newline label ref eqref pageref autoref cref Cref nameref cite citep citet '
  + 'footnote thanks footnotetext footnotemark url href includegraphics input include caption captionof verb ensuremath today '
  + 'appendix tableofcontents listoffigures listoftables maketitle title author date subtitle bibliography printbibliography '
  + 'addcontentsline newtheorem theoremstyle setcounter addtocounter stepcounter refstepcounter arabic roman Roman alph Alph '
  + 'fnsymbol value documentclass usepackage RequirePackage selectlanguage textcolor colorbox color multicolumn multirow marginpar '
  + 'section chapter quad qquad hspace vspace and abstractname contentsname listfigurename listtablename refname bibname '
  + 'figurename tablename chaptername appendixname partname proofname indexname').split(' ')]);
const RESERVED_THE = /^the(?:part|chapter|section|subsection|subsubsection|paragraph|subparagraph|equation|figure|table|footnote|mpfootnote|page|enumi{1,3}|enumiv)$/;
const KNOWN_ENVS = new Set([...VERBATIM_ENVS, ...MATH_ENVS, ...TABLE_ENVS, ...LIST_ENVS, ...Object.keys(FLOAT_ENVS), ...Object.keys(SUB_FLOATS),
  ...PICTURES, ...QUOTES, ...Object.keys(ALIGNS), ...PLAIN_ENVS, 'abstract', 'thebibliography', 'titlepage', 'proof', 'minipage', 'document', 'center']);
// commands a package's text passes on to the preamble (with their arguments)
const PASSED = { newtheorem: 'smomo', theoremstyle: 'm', numberwithin: 'omm', counterwithin: 'smm', counterwithout: 'smm', setcounter: 'mm' };

const AT = '\uE013';
/**
 * `src` with `@` in the names of its control words made U+E013 (a letter to texmacros.js and the
 * reader) where @ is a letter: from the start if `on`, else from a \makeatletter (to a
 * \makeatother). Its length is kept.
 */
function atLetters(src, on) {
  if (!on && !src.includes('\\makeatletter')) return src;
  return src.replace(/\\(?:([A-Za-z@\uE013]+)|[^])|%[^\n]*/g, (m, name) => {
    if (!name) return m;
    if (name === 'makeatletter') on = true;
    else if (name === 'makeatother') on = false;
    else if (on && name.includes('@')) return m.replace(/@/g, AT);
    return m;
  });
}

/** Where the arguments `pattern` (IGNORED's: s a star, o optional, m mandatory) of a command ending at s[j] end. */
function rawArgsEnd(s, j, pattern) {
  let k = j;
  const ws = () => { while (k < s.length && /[ \t\n\uE012]/.test(s[k])) k++; };
  for (const p of pattern) {
    const save = k;
    ws();
    if (p === 's') { if (s[k] === '*') k++; else k = save; } else if (p === 'o') {
      const e = s[k] === '[' ? s.indexOf(']', k) : -1;
      if (e > 0 && e - k < OPT_SCAN) k = e + 1; else k = save;
    } else if (s[k] === '{') {
      const e = rawGroupEnd(s, k);
      k = e > 0 ? e : k + 1;
    } else if (s[k] === '\\') {
      k++;
      if (isLetter(s.charCodeAt(k))) while (k < s.length && isLetter(s.charCodeAt(k))) k++;
      else k++;
    } else if (k < s.length) k++;
  }
  return k;
}

/** The name a definition (\newcommand{\foo}…, \def\foo…, \let\foo…) defines, or null. */
function definedName(def) {
  const m = /^\\[A-Za-z]+\*?\s*\{?\s*\\([A-Za-z\uE013]+)/.exec(def);
  return m ? m[1] : null;
}

/** A source as the renderer reads it: LF line ends, no NUL, none of the renderer's own marks. */
const cleanSource = (s) => String(s).replace(/\r\n?/g, '\n').replace(/\u0000/g, '�').replace(PRIVATE, '�');

/** `path` (in the repository) as a link from the directory `dir`. */
function relPath(dir, path) {
  const a = dir ? dir.split('/') : [];
  const b = path.split('/');
  let k = 0;
  while (k < a.length && k < b.length - 1 && a[k] === b[k]) k++;
  return '../'.repeat(a.length - k) + b.slice(k).join('/');
}

/** The directory of a path in the repository ('' at its root). */
const dirOf = (p) => (p && p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/**
 * `rel` from the directory `dir` (both in the repository, '' its root), `.` and `..` resolved;
 * null if it leaves the repository (above its root, or an absolute path).
 */
export function joinTex(dir, rel) {
  if (dir === null || /^(?:\/|~|[A-Za-z]:)/.test(rel)) return null;
  const parts = dir ? dir.split('/').filter((x) => x && x !== '.') : [];
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

/** The paths a file named `name` may be, in the order TeX tries them: in each of `dirs`, `.tex` added to a name without it. */
export function texCandidates(dirs, name) {
  const out = [];
  for (const d of dirs) {
    const p = joinTex(d, name);
    if (!p) continue;
    const base = p.slice(p.lastIndexOf('/') + 1);
    if (/\.tex$/i.test(base)) out.push(p);
    else {
      out.push(`${p}.tex`);
      if (/\.[A-Za-z0-9]{1,8}$/.test(base)) out.push(p);
    }
  }
  return [...new Set(out)];
}

function includeState({ files, path = '' }) {
  const get = files instanceof Map ? (p) => files.get(p) : (p) => (Object.hasOwn(files, p) ? files[p] : undefined);
  return {
    get, mainPath: path, mainDir: dirOf(path), includeOnly: null, status: new Map(), segments: [],
    needs: new Set(), used: new Set(), count: 0, chars: 0, packages: new Set(), loaded: new Set(), baseClass: null, bib: null,
  };
}

/** pos → the 0-based line of `text` it is on, plus `base` (asked for in increasing order, mostly). */
function lineCounter(text, base) {
  let at = 0;
  let line = base;
  return (pos) => {
    if (pos < at) { at = 0; line = base; }
    for (let j = text.indexOf('\n', at); j >= 0 && j < pos; j = text.indexOf('\n', j + 1)) line++;
    at = pos;
    return line;
  };
}

/** Where a line of `s` is commented out before `at`. */
function commentedAt(s, at) {
  const prefix = s.slice(s.lastIndexOf('\n', at - 1) + 1, at);
  return /(?:^|[^\\])(?:\\\\)*%/.test(prefix);
}

/** A file's document body, if it is a document of its own (a subfile): its text and first line; else all of it. */
function docBody(text) {
  const find = (re, from) => {
    re.lastIndex = from;
    for (let m; (m = re.exec(text));) if (!commentedAt(text, m.index)) return m;
    return null;
  };
  const b = find(/\\begin\s*\{document\}/g, 0);
  if (!b) return { text, line0: 0 };
  const from = b.index + b[0].length;
  const e = find(/\\end\s*\{document\}/g, from);
  let line0 = 0;
  for (let j = text.indexOf('\n'); j >= 0 && j < from; j = text.indexOf('\n', j + 1)) line0++;
  return { text: text.slice(from, e ? e.index : text.length), line0 };
}

/**
 * The files a LaTeX document reads (\input, \include …) as far as `opts.files` (path → text,
 * null if there is no such file, false if it could not be read) lets it be followed: `needs`,
 * the paths it may still read that are not in `files` (to fetch, then ask again: what they
 * include is known only once they are read); `used`, those it read; `packages`, the paths a
 * package or class it loads may be at, not in `files` (to read, as `needs`, those the
 * repository has: the others are standard packages, and are no files of its).
 * @param {string} source
 * @param {{path?: string, files: Object<string, string|null|false>|Map}} opts
 * @returns {{needs: string[], used: string[], packages: string[]}}
 */
export function latexIncludes(source, opts) {
  const { inc } = prepare(cleanSource(source), new Map(), new Map(), { files: opts.files ?? {}, path: opts.path ?? '' });
  return { needs: [...inc.needs], used: [...inc.used], packages: [...inc.packages] };
}

/** expandMacros, never throwing (a macro it cannot expand: its text). */
function expandSafe(s, macros) {
  try { return expandMacros(s, macros, {}); } catch { return s; }
}

/** An expansion as text on one line: its comments out, its newlines spaces (a blank line \par). */
function flatten(s) {
  return s.replace(/(^|[^\\])%[^\n]*\n?[ \t]*/g, '$1').replace(/\n[ \t]*\n\s*/g, ' \\par ').replace(/\n/g, ' ');
}

/** Where a braced group starting at s[k] ends (after its `}`), as read raw; -1 if not near. */
function rawGroupEnd(s, k) {
  let depth = 0;
  const cap = Math.min(s.length, k + 4000);
  for (let j = k; j < cap; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
    else if (c === '\n' && s[j + 1] === '\n') return -1;
  }
  return -1;
}

/** \verb|…| (\lstinline, \mintinline{lang}|…|): {from, to, end} of its text, or null. */
function verbEnd(s, j, name) {
  let k = j;
  if (s[k] === '*') k++;
  if (name === 'lstinline' && s[k] === '[') {
    const e = s.indexOf(']', k);
    if (e < 0 || e - k > 200) return null;
    k = e + 1;
  }
  if (name === 'mintinline') {
    const l = /^\{[^{}\n]*\}/.exec(s.slice(k, k + 100));
    if (!l) return null;
    k += l[0].length;
  }
  const d = s[k];
  if (!d || /[\sA-Za-z*\uE012]/.test(d)) return null;
  const close = d === '{' ? '}' : d;
  // on its line (a line's end a comment ate, in prepare()'s text, is one too), not far
  const cap = Math.min(s.length, k + 4000);
  for (let e = k + 1; e < cap; e++) {
    const c = s[e];
    if (c === close) return { from: k + 1, to: e, end: e + 1 };
    if (c === '\n' || c === '\uE012') return null;
  }
  return null;
}

/** The end of \DeclareRobustCommand…: read as \newcommand. */
function robustEnd(src, i, j) {
  const e = definitionEnd(`\\newcommand${src.slice(j)}`, 0);
  return e < 0 ? -1 : j + e - '\\newcommand'.length;
}

/** A macro call's extent: its arguments read as TeX reads them ({…} or a token each). */
function callEnd(s, j, entry) {
  const n = s.length;
  let k = j;
  const ws = () => { while (k < n && (s[k] === ' ' || s[k] === '\t' || s[k] === '\n')) k++; };
  if (entry.spec) {
    // (an xparse command: the spaces after its name are TeX's, then its arguments)
    while (s[k] === ' ' || s[k] === '\t') k++;
    if (s[k] === '\n') {
      let q = k + 1;
      while (s[q] === ' ' || s[q] === '\t') q++;
      if (s[q] !== '\n') k = q;
    }
    const a = specArgs(s, k, entry.spec);
    return { args: a.end, end: a.end };
  }
  const nargs = entry.nargs || 0;
  let need = nargs;
  if (entry.default != null && need > 0) {
    const save = k;
    ws();
    if (s[k] === '[') {
      const e = s.indexOf(']', k);
      if (e > 0 && e - k < OPT_SCAN) k = e + 1;
      else k = save;
    } else k = save;
    need--;
  }
  for (let a = 0; a < need; a++) {
    ws();
    if (k >= n) break;
    if (s[k] === '{') {
      const e = rawGroupEnd(s, k);
      k = e > 0 ? e : k + 1;
    } else if (s[k] === '\\') {
      k++;
      if (isLetter(s.charCodeAt(k))) while (k < n && isLetter(s.charCodeAt(k))) k++;
      else k++;
    } else k++;
  }
  const args = k;
  if (nargs === 0) {
    // the spaces after a control word are its own, and one line's end (not a blank line)
    while (s[k] === ' ' || s[k] === '\t') k++;
    if (s[k] === '\n') {
      let q = k + 1;
      while (s[q] === ' ' || s[q] === '\t') q++;
      if (s[q] !== '\n') k = q;
    }
  }
  return { args, end: Math.max(k, args) };
}

/** \newenvironment{name}[n][default]{begin}{end}, from after the command: {name, nargs, default, begin, end (code), stop (index)}. */
function environmentDefinition(s, j) {
  const m = /^\*?\s*\{([^{}\n]+)\}\s*(?:\[(\d)\])?\s*/.exec(s.slice(j, j + 200));
  if (!m) return null;
  let k = j + m[0].length;
  let dflt = null;
  if (m[2] && s[k] === '[') {
    const e = s.indexOf(']', k);
    if (e < 0 || e - k > 500) return null;
    dflt = s.slice(k + 1, e);
    k = e + 1;
    while (/\s/.test(s[k] || '')) k++;
  }
  const b = rawGroupEnd(s, k);
  if (s[k] !== '{' || b < 0) return null;
  let k2 = b;
  while (/\s/.test(s[k2] || '')) k2++;
  const e = rawGroupEnd(s, k2);
  if (s[k2] !== '{' || e < 0) return null;
  return { name: m[1].trim(), nargs: m[2] ? +m[2] : 0, default: dflt, begin: s.slice(k + 1, b - 1), end: s.slice(k2 + 1, e - 1), stop: e };
}

/**
 * The arguments of an xparse command (or environment) with the specification `spec`
 * (texmacros.js's parseSpec) in `s` from k, as raw text: {args (an absent optional one
 * -NoValue- or its default, a star \BooleanTrue or \BooleanFalse), end}. Spaces are skipped
 * before each but a trailing optional one, as texmacros.js does.
 */
function specArgs(s, k, spec) {
  const n = s.length;
  const args = [];
  let last = spec.length;
  while (last > 0 && !'mrRv'.includes(spec[last - 1].t)) last--;
  const ws = () => { while (k < n && /[ \t\n\uE012]/.test(s[k])) k++; };
  const delimited = (open, close) => {
    if (!s.startsWith(open, k)) return null;
    let level = 0;
    const cap = Math.min(n, k + OPT_SCAN);
    for (let e = k + open.length; e < cap; e++) {
      const c = s[e];
      if (c === '\\') { e++; continue; }
      if (c === '{') level++;
      else if (c === '}') level--;
      else if (level <= 0 && s.startsWith(close, e)) {
        const v = s.slice(k + open.length, e);
        k = e + close.length;
        return v;
      }
    }
    return null;
  };
  spec.forEach((p, idx) => {
    if (idx < last) ws();
    switch (p.t) {
      case 'm': {
        if (s[k] === '{') {
          const e = rawGroupEnd(s, k);
          if (e > 0) { args.push(s.slice(k + 1, e - 1)); k = e; break; }
        }
        const from = k;
        if (s[k] === '\\') {
          k++;
          if (isLetter(s.charCodeAt(k))) while (k < n && isLetter(s.charCodeAt(k))) k++;
          else k++;
        } else if (k < n) k++;
        args.push(s.slice(from, k));
        break;
      }
      case 's': case 't': {
        const c = p.t === 's' ? '*' : p.open;
        const yes = s.startsWith(c, k);
        if (yes) k += c.length;
        args.push(yes ? '\\BooleanTrue' : '\\BooleanFalse');
        break;
      }
      case 'g': case 'G': {
        const e = s[k] === '{' ? rawGroupEnd(s, k) : -1;
        if (e > 0) { args.push(s.slice(k + 1, e - 1)); k = e; } else args.push(p.t === 'G' ? p.d : NO_VALUE);
        break;
      }
      default: {
        const v = delimited(p.open ?? '[', p.close ?? ']');
        args.push(v ?? (p.d !== undefined ? p.d : NO_VALUE));
      }
    }
  });
  return { args, end: Math.min(k, n) };
}

/** \NewDocumentEnvironment{name}{spec}{begin}{end}, from after the command: as environmentDefinition's, with `spec`. */
function documentEnvironment(s, j) {
  const groups = [];
  let k = j;
  for (let g = 0; g < 4; g++) {
    while (/\s/.test(s[k] || '')) k++;
    const e = s[k] === '{' ? rawGroupEnd(s, k) : -1;
    if (e < 0) return null;
    groups.push(s.slice(k + 1, e - 1));
    k = e;
  }
  const spec = parseSpec(groups[1]);
  const name = groups[0].trim();
  if (!spec || !name || /[{}\\\n]/.test(name)) return null;
  return { name, nargs: spec.length, default: null, spec, begin: groups[2], end: groups[3], stop: k, open: [] };
}

/** The end code of an environment of the document's own, at its \end (an xparse one's may use its arguments). */
function envEnd(env) {
  if (!env.spec) return env.end;
  const args = env.open.pop() ?? [];
  return env.end.replace(/#([1-9])/g, (x, d) => args[d - 1] ?? '');
}

/** \begin{env} of the document's own: its begin code, its arguments put in. */
function expandEnvBegin(s, k, env, macros) {
  if (env.spec) {
    const a = specArgs(s, k, env.spec);
    if (env.open.length < 1000) env.open.push(a.args);
    const code = env.begin.replace(/#([1-9])/g, (x, d) => a.args[d - 1] ?? '');
    return { text: flatten(expandSafe(code, macros)), end: a.end };
  }
  const args = [];
  let need = env.nargs;
  const n = s.length;
  const ws = () => { while (k < n && /[ \t\n]/.test(s[k])) k++; };
  if (env.default != null && need > 0) {
    const save = k;
    ws();
    if (s[k] === '[') {
      const e = s.indexOf(']', k);
      if (e > 0 && e - k < OPT_SCAN) { args.push(s.slice(k + 1, e)); k = e + 1; } else { k = save; args.push(env.default); }
    } else { k = save; args.push(env.default); }
    need--;
  }
  for (let a = 0; a < need; a++) {
    ws();
    if (s[k] === '{') {
      const e = rawGroupEnd(s, k);
      if (e > 0) { args.push(s.slice(k + 1, e - 1)); k = e; continue; }
    }
    args.push(s[k] ?? '');
    k++;
  }
  const code = env.begin.replace(/#([1-9])/g, (x, d) => args[d - 1] ?? '');
  return { text: flatten(expandSafe(code, macros)), end: Math.min(k, n) };
}

// ---------------------------------------------------------------- 2. what matches what

/**
 * The braces that match ({ at i → its } in `brace[i]`, else -1) and the environments
 * (\begin at i → {end: where its \end is, after: past it}), outside verbatim text.
 */
function pairs(t, verb) {
  const n = t.length;
  const brace = new Int32Array(n).fill(-1);
  const envs = new Map();
  const stack = [];
  const open = []; // {name, at}
  let v = 0;
  const ENV = /\\(begin|end)\s*\{([^{}\n]*)\}/y;
  for (let i = 0; i < n; i++) {
    if (v < verb.length && i >= verb[v][0]) {
      i = verb[v][1] - 1;
      v++;
      continue;
    }
    const c = t[i];
    if (c === '{') stack.push(i);
    else if (c === '}') { if (stack.length) brace[stack.pop()] = i; }
    else if (c === '\\') {
      const d = t[i + 1];
      if (d === 'b' || d === 'e') {
        ENV.lastIndex = i;
        const m = ENV.exec(t);
        if (m) {
          const name = m[2].trim();
          if (m[1] === 'begin') open.push({ name, at: i });
          else {
            // the innermost one of that name (those left open inside it are never closed)
            for (let k = open.length - 1; k >= 0 && k >= open.length - 64; k--) {
              if (open[k].name !== name) continue;
              envs.set(open[k].at, { end: i, after: i + m[0].length });
              open.length = k;
              break;
            }
          }
          // (its name's braces are its own)
          i += m[0].length - 1;
          continue;
        }
      }
      i++;
    }
  }
  return { brace, envs };
}

// ---------------------------------------------------------------- styles

const STYLES = new Map();
const PLAIN = style({});
function style(f) {
  const key = `${f.b ? 'b' : ''}${f.i ? 'i' : ''}${f.tt ? 't' : ''}${f.sc ? 'c' : ''}${f.sf ? 'f' : ''}|${f.size || ''}|${f.color || ''}|${f.align || ''}`;
  let s = STYLES.get(key);
  if (!s) {
    s = Object.freeze({ b: !!f.b, i: !!f.i, tt: !!f.tt, sc: !!f.sc, sf: !!f.sf, size: f.size || '', color: f.color || '', align: f.align || '', key });
    STYLES.set(key, s);
  }
  return s;
}
const restyle = (st, change) => (change === 'emph' ? style({ ...st, i: !st.i }) : change === 'normal' ? style({ size: st.size, color: st.color, align: st.align }) : style({ ...st, ...change }));

/** Escaped text in the tags its style asks for. */
function wrap(st, html) {
  if (st === PLAIN || !html) return html;
  if (st.i) html = `<em>${html}</em>`;
  if (st.b) html = `<strong>${html}</strong>`;
  if (st.tt) html = `<span class="ltx-tt">${html}</span>`;
  if (st.sc) html = `<span class="ltx-sc">${html}</span>`;
  if (st.sf) html = `<span class="ltx-sf">${html}</span>`;
  if (st.size) html = `<span class="ltx-size-${st.size}">${html}</span>`;
  if (st.color) html = `<span class="ltx-c-${st.color}">${html}</span>`;
  return html;
}

// ---------------------------------------------------------------- what is being written

/** What a run of the text makes: blocks (paragraphs among them), or (inline) one piece of HTML. */
class Out {
  constructor(p, block) {
    this.p = p;
    this.isBlock = block;
    this.blocks = [];
    this.h = '';
    this.run = '';
    this.runSt = null;
    this.start = -1; // where the paragraph's first content is
    this.mark = 0;
    this.sp = false;
  }

  content() {
    if (this.start < 0) {
      this.start = this.p.at;
      this.mark = this.p.ctx.blockSeq;
    }
  }

  space() {
    if (this.start >= 0 || !this.isBlock) this.sp = true;
  }

  text(t) {
    if (!t) return;
    this.content();
    const st = this.p.style;
    if (this.sp) {
      // (a space between two styles is neither's)
      if (this.runSt === st) this.run += ' ';
      else { this.flushRun(); this.h += ' '; }
      this.sp = false;
    }
    if (this.runSt !== st) { this.flushRun(); this.runSt = st; }
    this.run += t;
  }

  html(h) {
    if (!h) return;
    this.content();
    this.flushRun();
    if (this.sp) { this.h += ' '; this.sp = false; }
    this.h += h;
  }

  flushRun() {
    if (this.run) {
      this.h += wrap(this.runSt, escapeHtml(this.run));
      this.run = '';
    }
  }

  /** A block (it carries its data-line): a paragraph's end before it; inline, in the text. */
  block(h) {
    if (!this.isBlock) {
      this.p.ctx.blockSeq++;
      this.html(h);
      return;
    }
    this.par();
    const align = this.p.style.align;
    this.blocks.push(align ? h.replace(/^<(\w+)(?: class="([^"]*)")?/, (m, tag, cls) => `<${tag} class="${cls ? `${cls} ` : ''}ltx-${align}"`) : h);
  }

  /** A line break (none before anything: LaTeX's "no line here to end"). */
  br() {
    if (this.start >= 0) { this.sp = false; this.html('<br>'); }
  }

  par() {
    if (!this.isBlock) { this.space(); return; }
    this.flushRun();
    this.sp = false;
    const h = this.h.replace(/^ +| +$/g, '');
    if (this.start >= 0 && h) {
      const align = this.p.style.align;
      const cls = align ? ` class="ltx-${align}"` : '';
      const at = this.p.attr(this.start);
      this.blocks.push(this.p.ctx.blockSeq !== this.mark ? `<div class="ltx-p${align ? ` ltx-${align}` : ''}"${at}>${h}</div>` : `<p${cls}${at}>${h}</p>`);
    }
    this.h = '';
    this.start = -1;
  }

  done() {
    if (this.isBlock) {
      this.par();
      return this.blocks;
    }
    this.flushRun();
    return this.h.replace(/^ +| +$/g, '');
  }
}

// ---------------------------------------------------------------- 3. the reader

class Reader {
  constructor(t, brace, envs, ctx) {
    this.s = t;
    this.brace = brace;
    this.envs = envs;
    this.ctx = ctx;
    this.i = 0;
    this.end = t.length;
    this.at = 0;
    this.style = PLAIN;
    this.depth = 0;
    this.noMath = { $: -1, $$: -1, ')': -1, ']': -1 }; // (by the delimiter closing: none before there)
    // where each line starts: after a '\n' or a GAP
    const starts = [];
    for (let k = 0; k < t.length; k++) {
      const c = t.charCodeAt(k);
      if (c === 10 || c === 0xe012) starts.push(k + 1);
    }
    this.starts = Int32Array.from(starts);
    // the stretches of included files' text (prepare(), include()), and the lines they start at
    this.segs = (ctx.segments ?? []).map((g) => ({ ...g, base: this.lineAt(g.from) }));
  }

  /** The 0-based source line of position `pos`. */
  lineAt(pos) {
    const a = this.starts;
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid] <= pos) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * The source line of position `pos`, as data-line: the main file's. Text from an included
   * file claims the line of the command that included it (in the main file), and names its
   * own file and line in data-file, data-file-line.
   */
  attr(pos) {
    const n = this.lineAt(pos);
    const segs = this.segs;
    let lo = 0;
    let hi = segs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (segs[mid].from <= pos) lo = mid + 1;
      else hi = mid;
    }
    const g = segs[lo - 1];
    if (!g) return ` data-line="${n}"`;
    const line = g.line0 + n - g.base;
    if (g.file === null) return ` data-line="${line}"`;
    return ` data-line="${g.top}" data-file="${escapeHtml(g.file)}" data-file-line="${line}"`;
  }

  /** The text of [a, b), its eaten lines' marks out. */
  raw(a, b) { return this.s.slice(a, b).replace(/\uE012/g, ''); }

  // ---- reading arguments

  /** Past spaces, tabs, eaten lines and one line's end (not a blank line's). */
  skipSpace() {
    const s = this.s;
    for (;;) {
      while (this.i < this.end && (s[this.i] === ' ' || s[this.i] === '\t' || s[this.i] === GAP)) this.i++;
      if (s[this.i] === '\n' && this.i < this.end) {
        let k = this.i + 1;
        while (k < this.end && (s[k] === ' ' || s[k] === '\t')) k++;
        if (s[k] === '\n') return;
        this.i = k;
        continue;
      }
      return;
    }
  }

  /** After a control word: its spaces, and one line's end, as TeX skips them. */
  skipWordSpace() {
    const s = this.s;
    while (this.i < this.end && (s[this.i] === ' ' || s[this.i] === '\t')) this.i++;
    if (this.i < this.end && (s[this.i] === '\n' || s[this.i] === GAP)) {
      let k = this.i + 1;
      while (k < this.end && (s[k] === ' ' || s[k] === '\t')) k++;
      if (s[k] !== '\n') this.i = k;
    }
  }

  /** `*` next (consumed), or not. */
  star() {
    if (this.s[this.i] === '*') { this.i++; return true; }
    return false;
  }

  /** An optional argument [ … ]: its range, or null (nothing consumed). */
  opt() {
    const save = this.i;
    this.skipSpace();
    const s = this.s;
    if (s[this.i] !== '[') { this.i = save; return null; }
    const cap = Math.min(this.end, this.i + OPT_SCAN);
    for (let k = this.i + 1; k < cap; k++) {
      const c = s[k];
      if (c === '\\') { k++; continue; }
      if (c === '{') {
        const q = this.brace[k];
        if (q < 0 || q >= this.end) break;
        k = q;
        continue;
      }
      if (c === ']') {
        const r = [this.i + 1, k];
        this.i = k + 1;
        return r;
      }
      if (c === '\n' && s[k + 1] === '\n') break;
    }
    this.i = save;
    return null;
  }

  /** A mandatory argument: a {group}'s inside, a control sequence or one character; null at the end. */
  arg() {
    this.skipSpace();
    const s = this.s;
    if (this.i >= this.end) return null;
    if (s[this.i] === '{') {
      let q = this.brace[this.i];
      if (q < 0 || q >= this.end) q = this.end; // (never closed: to the end)
      const r = [this.i + 1, q];
      this.i = Math.min(q + 1, this.end);
      return r;
    }
    if (s[this.i] === '}') return null;
    const a = this.i;
    if (s[this.i] === '\\') {
      this.i++;
      if (isLetter(s.charCodeAt(this.i))) while (this.i < this.end && isLetter(s.charCodeAt(this.i))) this.i++;
      else this.i++;
    } else {
      const cp = s.codePointAt(this.i);
      this.i += cp > 0xffff ? 2 : 1;
    }
    return [a, this.i];
  }

  /** An environment's {name} (its braces are not in the brace map: pairs() reads them). */
  envName() {
    const m = /[ \t]*\{([^{}\n]*)\}/y;
    m.lastIndex = this.i;
    const r = m.exec(this.s);
    if (!r || m.lastIndex > this.end) return this.argText();
    this.i = m.lastIndex;
    return r[1].trim();
  }

  argText() {
    const r = this.arg();
    return r ? this.raw(r[0], r[1]) : '';
  }

  optText() {
    const r = this.opt();
    return r ? this.raw(r[0], r[1]) : null;
  }

  /** Arguments to skip, by a pattern of o (optional), m (mandatory), s (a star). */
  skipArgs(pattern) {
    for (const p of pattern) {
      if (p === 'o') this.opt();
      else if (p === 's') this.star();
      else this.arg();
    }
  }

  // ---- reading the text

  /** [a, b) as blocks. */
  blocks(a, b, opts = {}) {
    const out = new Out(this, true);
    this.read(a, b, out, opts);
    return out.done();
  }

  /** [a, b) as inline HTML. */
  inline(a, b, opts = {}) {
    if (!a && a !== 0) return '';
    const out = new Out(this, false);
    this.read(a, b, out, opts);
    return out.done();
  }

  /** The inline HTML of the next argument (with `change` to its style, if any). */
  argHtml(change = null) {
    const r = this.arg();
    if (!r) return '';
    const st = this.style;
    if (change) this.style = restyle(st, change);
    const h = this.inline(r[0], r[1]);
    this.style = st;
    return h;
  }

  /** Reads [a, b) into `out`. A group's style ends with it, and so does the range's. */
  read(a, b, out, opts = {}) {
    const save = [this.i, this.end, this.style];
    this.i = a;
    this.end = Math.min(b, this.s.length);
    if (++this.depth > MAX_DEPTH) {
      // nested deeper than any document: the rest as its source
      out.text(this.raw(a, this.end).replace(/\s+/g, ' '));
      if (out.isBlock) out.par();
      this.depth--;
      [this.i, this.end, this.style] = save;
      return;
    }
    const groups = [];
    const s = this.s;
    const TEXT = /[^\\{}$\n\uE012\uE002 \t~\-`'&^_#"]+/y;
    try {
      while (this.i < this.end) {
        const c = s[this.i];
        this.at = this.i;
        if (c === '\\') {
          this.command(out, opts);
          continue;
        }
        if (c === '{') { groups.push(this.style); this.i++; continue; }
        if (c === '}') { if (groups.length) this.style = groups.pop(); this.i++; continue; }
        if (c === ' ' || c === '\t') { out.space(); this.i++; continue; }
        if (c === '\n' || c === GAP) { this.lineEnd(out); continue; }
        if (c === '$') { this.dollar(out); continue; }
        if (c === '~') { out.text(' '); this.i++; continue; }
        if (c === '-') {
          const m = /-{1,3}/y;
          m.lastIndex = this.i;
          const d = m.exec(s)[0];
          out.text(d.length === 3 ? '—' : d.length === 2 ? '–' : '-');
          this.i += d.length;
          continue;
        }
        if (c === '`') {
          if (s[this.i + 1] === '`') { out.text('“'); this.i += 2; } else { out.text('‘'); this.i++; }
          continue;
        }
        if (c === "'") {
          if (s[this.i + 1] === "'") { out.text('”'); this.i += 2; } else { out.text('’'); this.i++; }
          continue;
        }
        if (c === '"') {
          // babel's czech: "` and "' are „ and “; otherwise a plain "
          const d = s[this.i + 1];
          if (d === '`' && this.ctx.lang !== 'en') { out.text('„'); this.i += 2; continue; }
          if (d === "'" && this.ctx.lang !== 'en') { out.text('“'); this.i += 2; continue; }
          if (d === '-' && this.ctx.lang !== 'en') { out.text('-'); this.i += 2; continue; }
          out.text('"');
          this.i++;
          continue;
        }
        if (c === '\uE002') { this.macroError(out); continue; }
        if (c === '&' || c === '^' || c === '_' || c === '#') { out.text(c); this.i++; continue; }
        TEXT.lastIndex = this.i;
        const m = TEXT.exec(s);
        if (!m) { out.text(c); this.i++; continue; }
        const e = Math.min(this.end, this.i + m[0].length);
        out.text(s.slice(this.i, e));
        this.i = e;
      }
    } finally {
      // (a paragraph ends with the range, in its style: \centering in a figure)
      if (out.isBlock) out.par();
      this.depth--;
      [this.i, this.end, this.style] = save;
    }
  }

  /** At a line's end: a space, nothing (an eaten one), or a paragraph's end (a blank line). */
  lineEnd(out) {
    const s = this.s;
    const c = s[this.i];
    let k = this.i + 1;
    while (k < this.end && (s[k] === ' ' || s[k] === '\t')) k++;
    if (s[k] === '\n' && k < this.end) {
      while (k < this.end && /[\s\uE012]/.test(s[k])) k++;
      this.i = k;
      out.par();
      return;
    }
    if (c === '\n') out.space();
    this.i++;
  }

  macroError(out) {
    const e = this.s.indexOf(ERR_CLOSE, this.i);
    const stop = e < 0 || e >= this.end ? this.end : e;
    const msg = this.s.slice(this.i + 1, stop);
    out.html(`<span class="ltx-error" title="${escapeHtml(msg)}">${escapeHtml(msg)}</span>`);
    this.i = Math.min(this.end, stop + 1);
  }

  // ---- maths

  /** $…$ or $$…$$ (an unclosed $ is a dollar sign). */
  dollar(out) {
    const s = this.s;
    const display = s[this.i + 1] === '$';
    const from = this.i + (display ? 2 : 1);
    const kind = display ? '$$' : '$';
    const e = from < this.noMath[kind] ? -1 : this.mathEnd(from, kind);
    if (e < 0) {
      out.text(display ? '$$' : '$');
      this.i = from;
      return;
    }
    const tex = this.raw(from, e);
    this.i = e + kind.length;
    if (display) this.display(out, tex, this.at, null);
    else out.html(this.inlineMath(tex));
  }

  /** Where the maths from `from` closes with `kind` ($, $$, \), \]); -1 (noted) if not before a blank line. */
  mathEnd(from, kind) {
    const s = this.s;
    let depth = 0;
    for (let k = from; k < this.end; k++) {
      const c = s[k];
      if (c === '\\') {
        if (kind === ')' && s[k + 1] === ')') return k;
        if (kind === ']' && s[k + 1] === ']') return k;
        k++;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '$' && depth <= 0 && (kind === '$' || kind === '$$')) {
        if (kind === '$') return k;
        if (s[k + 1] === '$') return k;
        k++;
      } else if (c === '\n') {
        let q = k + 1;
        while (q < this.end && (s[q] === ' ' || s[q] === '\t' || s[q] === GAP)) q++;
        if (s[q] === '\n') { this.noMath[kind] = q; return -1; }
      }
    }
    this.noMath[kind] = this.end;
    return -1;
  }

  inlineMath(tex) {
    const m = texToMathML(tex, { macros: this.ctx.macros, scoped: true });
    return `<span class="math math-inline" title="$${escapeHtml(tex.trim())}$">${m}</span>`;
  }

  /**
   * Displayed maths: \[…\], $$…$$ (env null), or an environment (`env` its name, `tex` its body),
   * numbered as LaTeX numbers it, its \label's made.
   */
  display(out, tex, at, env) {
    const ctx = this.ctx;
    const id = `${ID_PREFIX}ltx-eq-${++ctx.displays}`;
    const labels = [];
    const LABEL = /\\label\s*\{([^{}]*)\}/g;
    const TAG = /\\tag(\*?)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/;
    const NONUM = /\\(?:nonumber|notag)(?![A-Za-z])/;
    const starred = !env || env.endsWith('*') || env === 'displaymath' || env === 'math';
    const base = env ? env.replace(/\*$/, '') : '';
    let html;
    if (ROW_ENVS.has(base) || base === 'multline') {
      const rows = mathRows(tex);
      const last = rows.length - 1;
      const tags = rows.map((r, k) => {
        const t = r.match(TAG);
        let tag = '';
        if (t) tag = t[1] ? t[2] : `(${t[2]})`;
        else if (!starred && !NONUM.test(r) && !(base === 'multline' && k < last)) {
          ctx.counters.step('equation');
          tag = `(${ctx.counters.the('equation')})`;
        }
        for (const l of r.matchAll(LABEL)) labels.push([l[1], tag.replace(/^\((.*)\)$/, '$1')]);
        return tag;
      });
      const clean = rows.map((r) => r.replace(TAG, '').replace(LABEL, ''));
      const any = tags.some(Boolean);
      const name = base === 'eqnarray' ? 'eqnarray' : base;
      const opt = base === 'alignat' ? (/^\s*\{[^{}]*\}/.exec(tex)?.[0] ?? '') : '';
      const body = opt ? clean.map((r, k) => (k === 0 ? r.replace(/^\s*\{[^{}]*\}/, '') : r)) : clean;
      const math = texToMathML(`\\begin{${name}}${opt}${body.join('\\\\')}\\end{${name}}`, { display: true, macros: ctx.macros, scoped: true, rowTags: any ? tags : null });
      html = `<div class="math math-display${any ? ' ltx-rows' : ''}" id="${id}"${this.attr(at)} title="${escapeHtml(tex.trim())}">${math}</div>`;
    } else {
      const t = tex.match(TAG);
      let tag = '';
      if (t) tag = t[1] ? t[2] : `(${t[2]})`;
      else if (!starred && !NONUM.test(tex)) {
        ctx.counters.step('equation');
        tag = `(${ctx.counters.the('equation')})`;
      }
      for (const l of tex.matchAll(LABEL)) labels.push([l[1], tag.replace(/^\((.*)\)$/, '$1')]);
      const clean = tex.replace(TAG, '').replace(LABEL, '');
      const math = texToMathML(clean, { display: true, macros: ctx.macros, scoped: true });
      html = `<div class="math math-display${tag ? ' ltx-numbered' : ''}" id="${id}"${this.attr(at)} title="${escapeHtml(tex.trim())}">${math}${tag ? `<span class="ltx-eqno">${escapeHtml(tag)}</span>` : ''}</div>`;
    }
    // (in maths without a number, a \label is the last number's, as in LaTeX)
    for (const [key, num] of labels) this.defineLabel(key, num ? { num, id, kind: 'equation' } : { ...ctx.lastRef, id: ctx.lastRef.id ?? id });
    out.block(html);
  }

  // ---- commands

  /** A control sequence at this.i: read, and what it makes put into `out`. */
  command(out, opts) {
    const s = this.s;
    const at = this.i;
    const d = s[this.i + 1];
    if (d === undefined || this.i + 1 >= this.end) { this.i++; out.text('\\'); return null; }
    if (!isLetter(s.charCodeAt(this.i + 1))) {
      this.i += 2;
      return this.symbol(d, out, at);
    }
    let j = this.i + 1;
    while (j < this.end && isLetter(s.charCodeAt(j))) j++;
    const name = s.slice(this.i + 1, j);
    this.i = j;
    this.word(name, out, at, opts);
    return null;
  }

  /** A control symbol: \\, \%, \', \[ … */
  symbol(d, out, at) {
    switch (d) {
      case '\\': {
        this.star();
        this.opt();
        out.br();
        return null;
      }
      case '%': case '&': case '$': case '#': case '_': case '{': case '}': out.text(d); return null;
      case ' ': case '\n': case '\t': out.text(' '); return null;
      case ',': out.text(' '); return null;
      case ';': case ':': case '>': out.text(' '); return null;
      case '!': case '/': case '@': case GAP: return null;
      case '-': out.text('­'); return null;
      case '(': case '[': {
        const close = d === '(' ? ')' : ']';
        const e = this.i < this.noMath[close] ? -1 : this.mathEnd(this.i, close);
        if (e < 0) { out.text(`\\${d}`); return null; }
        const tex = this.raw(this.i, e);
        this.i = e + 2;
        if (d === '(') out.html(this.inlineMath(tex));
        else this.display(out, tex, at, null);
        return null;
      }
      case ')': case ']': return null;
      default:
        if (Object.hasOwn(TEXT_ACCENTS, d)) {
          out.text(this.accent(d));
          return null;
        }
        out.text(d);
        return null;
    }
  }

  /** \'e, \v{c}, \"{\i}: the letter with its accent (\^{} alone: the accent's own sign). */
  accent(a) {
    const r = this.arg();
    let base = r ? this.raw(r[0], r[1]).trim() : '';
    if (base === '\\i') base = 'i';
    else if (base === '\\j') base = 'j';
    else if (/^\\[A-Za-z]+$/.test(base)) base = SYMBOLS[base.slice(1)] ?? base.slice(1);
    if (!base) return { '^': '^', '~': '~', '"': '¨', "'": '´', '`': '`', '=': '¯', '.': '˙', v: 'ˇ', u: '˘', H: '˝', c: '¸', k: '˛', r: '˚' }[a] ?? '';
    return (base + TEXT_ACCENTS[a]).normalize('NFC');
  }

  /** A control word `name` (its spaces skipped as TeX does, unless it reads arguments). */
  word(name, out, at, opts) {
    const ctx = this.ctx;
    // the letters that are accents: \v{c}, \u{a}, \H{o}, \c{c}, \k{a}, \r{u}, \d{a}, \b{a}, \t{oo}
    if (name.length === 1 && Object.hasOwn(TEXT_ACCENTS, name)) {
      const save = this.i;
      this.skipWordSpace();
      if (this.i < this.end && !/[\s}]/.test(this.s[this.i])) { out.text(this.accent(name)); return; }
      this.i = save;
    }
    if (name === 't' && this.s[this.i] === '{') { out.html(this.argHtml()); return; } // (the tie over two letters)
    if (Object.hasOwn(LEVELS, name)) return this.heading(name, out, at);
    if (Object.hasOwn(FORMATS, name)) return this.format(name, out);
    if (Object.hasOwn(DECLARATIONS, name)) {
      this.skipWordSpace();
      this.style = restyle(this.style, DECLARATIONS[name]);
      return;
    }
    switch (name) {
      case 'begin': return this.environment(out, at, opts);
      case 'end': {
        const nm = this.envName();
        out.html(`<span class="ltx-error" title="${escapeHtml(`\\end{${nm}} without its \\begin`)}">\\end{${escapeHtml(nm)}}</span>`);
        return;
      }
      case 'item': case 'bibitem': {
        // (outside a list)
        const o = this.opt();
        if (name === 'bibitem') this.arg();
        out.text(o ? this.raw(o[0], o[1]) : '•');
        out.space();
        return;
      }
      case 'par': this.skipWordSpace(); out.par(); return;
      case 'newline': case 'linebreak': case 'break': this.opt(); this.skipWordSpace(); out.br(); return;
      case 'label': {
        const key = this.argText().trim();
        if (!key) return;
        const ref = ctx.lastRef;
        if (ref.id && ref.kind !== 'text') this.defineLabel(key, ref);
        else {
          const id = idOf('label', key);
          if (this.defineLabel(key, { ...ref, id })) out.html(`<span class="ltx-anchor" id="${escapeHtml(id)}"></span>`);
        }
        return;
      }
      case 'ref': case 'eqref': case 'pageref': case 'autoref': case 'cref': case 'Cref': case 'vref': case 'nameref':
      case 'cpageref': case 'Autoref': case 'labelcref': case 'crefrange': case 'subref': {
        this.star();
        const key = this.argText();
        if (name === 'crefrange') this.arg();
        out.html(this.pending({ kind: name, keys: key.split(',').map((k) => k.trim()).filter(Boolean), link: !ctx.inLink }));
        return;
      }
      case 'cite': case 'citep': case 'citet': case 'parencite': case 'textcite': case 'autocite': case 'Cite': case 'Citep': case 'Citet':
      case 'footcite': case 'cites': case 'citealp': case 'citealt': case 'citeauthor': case 'citeyear': case 'supercite': case 'smartcite':
      case 'Citeauthor': case 'citeyearpar': case 'citenum': case 'Textcite': case 'Parencite': case 'Autocite': case 'Citealp': case 'Citealt': {
        this.star();
        const pre = this.optText();
        const post = this.optText();
        const keys = this.argText().split(',').map((k) => k.trim()).filter(Boolean);
        // one optional argument is the note after (natbib, biblatex); two, the note before and after
        const note = post !== null ? post : pre;
        const before = post !== null ? pre : null;
        for (const k of keys) if (ctx.cited.size < 100000) ctx.cited.add(k);
        out.html(this.pending({ kind: 'cite', cmd: name, keys, note, before, link: !ctx.inLink }));
        return;
      }
      case 'nocite': {
        for (const k of this.argText().split(',').map((x) => x.trim()).filter(Boolean)) {
          if (k === '*') ctx.citeAll = true;
          else if (ctx.cited.size < 100000) ctx.cited.add(k);
        }
        return;
      }
      case 'footnote': case 'thanks': case 'footnotetext': case 'footnotemark': return this.footnote(name, out);
      case 'url': case 'path': {
        const u = this.argText().replace(/\\([#%&_~$^{}])/g, '$1');
        out.html(this.link(u, `<span class="ltx-tt ltx-url">${escapeHtml(u)}</span>`));
        return;
      }
      case 'href': {
        const u = this.argText().replace(/\\([#%&_~$^{}])/g, '$1');
        const inLink = ctx.inLink;
        ctx.inLink = true;
        const label = this.argHtml();
        ctx.inLink = inLink;
        out.html(this.link(u, label));
        return;
      }
      case 'hyperref': {
        const o = this.optText();
        if (o !== null) {
          const inLink = ctx.inLink;
          ctx.inLink = true;
          const label = this.argHtml();
          ctx.inLink = inLink;
          out.html(this.pending({ kind: 'hyperref', keys: [o.trim()], label, link: !inLink }));
        } else {
          const u = this.argText();
          this.arg();
          this.arg();
          out.html(this.link(u, this.argHtml()));
        }
        return;
      }
      case 'includegraphics': case 'includesvg': case 'includepdf': {
        this.star();
        const o = this.optText() ?? '';
        this.opt();
        out.html(this.graphic(this.argText(), o));
        return;
      }
      case 'input': case 'include': case 'subfile': case 'InputIfFileExists': case 'lstinputlisting': case 'inputminted': case 'verbatiminput':
      case 'import': case 'subimport': case 'includefrom': case 'subincludefrom': case 'inputfrom': case 'subinputfrom': {
        const read = ctx.inc?.status.get(at);
        if (read) {
          // (a file prepare() did not read in its place: why)
          this.i = read.end;
          out.block(this.inputNote(read, at));
          return;
        }
        if (name === 'lstinputlisting') this.opt();
        if (name === 'inputminted') { this.opt(); this.arg(); }
        let dir = '';
        if (/import|from$/.test(name)) dir = this.argText().trim();
        const f = this.argText().trim();
        if (name === 'InputIfFileExists') { this.arg(); this.arg(); }
        if (f) out.block(this.inputBlock(name, dir, f, at));
        return;
      }
      case 'caption': case 'captionof': case 'subcaption': case 'subcaptionbox': return this.caption(name, out, at);
      case 'verb': case 'lstinline': case 'mintinline': case 'Verb': {
        const e = verbEnd(this.s, this.i, name);
        if (!e || e.end > this.end) { out.text(`\\${name}`); return; }
        out.html(`<code class="ltx-code">${escapeHtml(this.raw(e.from, e.to))}</code>`);
        this.i = e.end;
        return;
      }
      case 'ensuremath': { const r = this.arg(); if (r) out.html(this.inlineMath(this.raw(r[0], r[1]))); return; }
      case 'today': this.skipWordSpace(); out.text(this.today()); return;
      case 'appendix': this.skipWordSpace(); this.appendix(); return;
      case 'tableofcontents': case 'listoffigures': case 'listoftables': {
        this.skipWordSpace();
        const kind = { tableofcontents: 'toc', listoffigures: 'lof', listoftables: 'lot' }[name];
        out.block(`<div class="ltx-toc${kind === 'toc' ? '' : ` ltx-${kind}`}"${this.attr(at)}>${this.pending({ kind })}</div>`);
        return;
      }
      case 'maketitle': this.skipWordSpace(); out.block(this.titleBlock(at)); return;
      case 'title': case 'author': case 'date': case 'subtitle': case 'institute': {
        this.opt();
        const r = this.arg();
        if (r) ctx.meta[name] = r;
        return;
      }
      case 'and': out.html('<span class="ltx-and"></span>'); return;
      case 'bibliography': case 'printbibliography': case 'putbib': {
        const files = name === 'bibliography' ? this.argText() : (this.opt(), '');
        // (its .bib files read: BibTeX's bibliography, made at the end, once all is cited)
        if (ctx.inc?.bib) out.block(this.pending({ kind: 'bibliography', attr: this.attr(at) }));
        else out.block(this.bibliographyNote(files, at));
        return;
      }
      case 'addcontentsline': {
        const where = this.argText().trim();
        const level = this.argText().trim();
        const r = this.arg();
        if (where === 'toc' && Object.hasOwn(LEVELS, level) && r) {
          const html = this.inline(r[0], r[1]);
          const id = `${ID_PREFIX}ltx-toc-${++ctx.tocAnchors}`;
          ctx.headings.push({ level, number: '', html, id, toc: true });
          out.html(`<span class="ltx-anchor" id="${id}"></span>`);
        }
        return;
      }
      case 'newtheorem': return this.newTheorem();
      case 'theoremstyle': ctx.thmStyle = this.argText().trim(); return;
      case 'numberwithin': case 'counterwithin': {
        this.star();
        this.opt();
        const c = this.argText().trim();
        const w = this.argText().trim();
        if (c && w) { const k = ctx.counters.get(c); k.within = w; k.prefix = true; }
        return;
      }
      case 'counterwithout': { this.star(); const c = this.argText().trim(); this.arg(); if (c) { const k = ctx.counters.get(c); k.within = null; k.prefix = false; } return; }
      case 'setcounter': case 'addtocounter': {
        const c = this.argText().trim();
        const v = parseInt(this.argText().replace(/\s/g, ''), 10);
        if (!Number.isFinite(v)) return;
        if (c === 'secnumdepth') ctx.secnumdepth = name === 'setcounter' ? v : ctx.secnumdepth + v;
        else if (c === 'tocdepth') ctx.tocdepth = name === 'setcounter' ? v : ctx.tocdepth + v;
        else if (ctx.counters.has(c)) ctx.counters.set(c, name === 'setcounter' ? v : ctx.counters.get(c).v + v);
        return;
      }
      case 'stepcounter': case 'refstepcounter': { const c = this.argText().trim(); if (ctx.counters.has(c)) ctx.counters.step(c); return; }
      case 'arabic': case 'roman': case 'Roman': case 'alph': case 'Alph': case 'fnsymbol': {
        const c = this.argText().trim();
        out.text(ctx.counters.has(c) ? FORMATTERS[name](ctx.counters.get(c).v) : '');
        return;
      }
      case 'value': { const c = this.argText().trim(); out.text(String(ctx.counters.has(c) ? ctx.counters.get(c).v : 0)); return; }
      case 'documentclass': this.opt(); this.arg(); return;
      case 'usepackage': case 'RequirePackage': {
        const o = this.optText();
        const p = this.argText();
        this.usePackage(o, p);
        return;
      }
      case 'selectlanguage': case 'setdefaultlanguage': case 'setmainlanguage': {
        this.opt();
        const l = this.argText().trim();
        if (name !== 'selectlanguage' || !ctx.langFixed) this.setLanguage(l);
        return;
      }
      case 'graphicspath': {
        const r = this.arg();
        if (r) ctx.graphicspath = [...this.raw(r[0], r[1]).matchAll(/\{([^{}]*)\}/g)].map((m) => m[1].trim()).filter(Boolean);
        return;
      }
      case 'textcolor': case 'colorbox': case 'fcolorbox': case 'color': {
        this.opt();
        const c = this.argText().trim();
        if (name === 'fcolorbox') this.arg();
        const colour = COLOURS[c] ?? '';
        if (name === 'color') { this.style = restyle(this.style, { color: colour }); return; }
        out.html(name === 'textcolor' ? this.argHtml({ color: colour }) : `<span class="ltx-box">${this.argHtml()}</span>`);
        return;
      }
      case 'resizebox': case 'scalebox': case 'rotatebox': case 'reflectbox': case 'adjustbox': {
        if (name === 'rotatebox') this.opt();
        const first = name !== 'reflectbox' ? this.argText() : '';
        if (name === 'resizebox') this.arg();
        if (name === 'scalebox') this.opt();
        // (a TikZ picture in it: as wide as asked, or scaled)
        const box = ctx.tikzBox;
        if (name === 'resizebox') ctx.tikzBox = { width: this.width(first) };
        else if (name === 'scalebox') ctx.tikzBox = { scale: parseFloat(first) || 1 };
        try {
          this.content(out);
        } finally {
          ctx.tikzBox = box;
        }
        return;
      }
      case 'tikzset': this.ctx.tikzStyles.push(this.argText()); return;
      case 'tikzstyle': {
        const n = this.argText();
        const m = /^\s*(\+?)=\s*/.exec(this.s.slice(this.i, this.i + 10));
        if (m) this.i += m[0].length;
        const o = this.opt();
        if (o && n.trim()) this.ctx.tikzStyles.push(`${n.trim()}/.${m?.[1] ? 'append style' : 'style'}={${this.raw(o[0], o[1])}}`);
        return;
      }
      case 'definecolor': case 'colorlet': {
        this.opt();
        const n = this.argText().trim();
        if (name === 'colorlet') {
          this.opt();
          const spec = this.argText().trim();
          if (n) this.ctx.tikzColours.set(n, { spec });
          return;
        }
        const model = this.argText();
        const values = this.argText();
        const hex = ctx.tikz ? ctx.tikz.defineColour(model, values) : null;
        if (n && hex) this.ctx.tikzColours.set(n, { hex });
        return;
      }
      case 'tikz': {
        // \tikz[options] path; or \tikz[options]{paths}
        const o = this.opt();
        this.skipSpace();
        let body;
        if (this.s[this.i] === '{') {
          const r = this.arg();
          body = r ? this.raw(r[0], r[1]) : '';
        } else {
          const semi = this.s.indexOf(';', this.i);
          const e = semi < 0 || semi >= this.end || semi - this.i > 4000 ? this.i : semi + 1;
          body = this.raw(this.i, e);
          this.i = e;
        }
        const pic = ctx.tikz ? this.tikzPicture(o ? this.raw(o[0], o[1]) : '', body, 'inline') : null;
        out.html(pic ? pic.svg : '<span class="ltx-unknown" title="\\tikz: not drawn here">TikZ</span>');
        return;
      }
      case 'raisebox': this.arg(); this.opt(); this.opt(); this.content(out); return;
      case 'multicolumn': this.arg(); this.arg(); this.content(out); return;
      case 'multirow': this.opt(); this.arg(); this.opt(); this.arg(); this.opt(); this.content(out); return;
      case 'makecell': case 'thead': case 'shortstack': this.opt(); this.content(out); return;
      case 'frametitle': case 'framesubtitle': {
        const h = this.argHtml();
        out.block(`<div class="ltx-frametitle"${this.attr(at)}>${h}</div>`);
        return;
      }
      case 'quad': case 'qquad': case 'hfill': case 'dotfill': case 'hrulefill': this.skipWordSpace(); out.text(IGNORED_SPACES[name]); return;
      case 'hspace': { this.star(); this.arg(); out.space(); return; }
      case 'enquote': case 'uv': case 'foreignquote': {
        const [o, c] = this.ctx.lang === 'en' ? ['“', '”'] : ['„', '“'];
        if (name === 'foreignquote') this.arg();
        out.html(`${o}${this.argHtml()}${c}`);
        return;
      }
      case 'marginpar': case 'marginnote': case 'todo': {
        this.opt();
        const h = this.argHtml();
        out.html(`<span class="ltx-margin">${h}</span>`);
        return;
      }
      case 'S': case 'P': case 'dag': case 'ddag': break;
      default:
    }
    if (name === 'xspace') {
      // a space, unless punctuation, a group's end or a line's end follows (as the xspace package)
      this.skipWordSpace();
      const rest = this.s.slice(this.i, Math.min(this.end, this.i + 14));
      if (rest && !/^(?:[\s,.'\/?;:!~\-)}\]\uE012]|\\(?:[ \/]|footnote|footnotemark|\\|par(?![A-Za-z])))/.test(rest)) out.text(' ');
      return;
    }
    if (Object.hasOwn(SYMBOLS, name)) {
      this.skipWordSpace();
      // \ldots{} and the like: the braces are nothing
      if (this.s.startsWith('{}', this.i)) this.i += 2;
      out.text(SYMBOLS[name]);
      return;
    }
    if (Object.hasOwn(IGNORED, name)) {
      const pattern = IGNORED[name];
      if (pattern) this.skipArgs(pattern);
      else this.skipWordSpace();
      return;
    }
    if (name.startsWith('the') && ctx.counters.has(name.slice(3))) {
      this.skipWordSpace();
      out.text(ctx.counters.the(name.slice(3)));
      return;
    }
    this.unknown(name, out);
  }

  /** A command it does not know: its arguments' text, marked, its name in the tooltip (alone: its name, muted). */
  unknown(name, out) {
    const parts = [];
    for (let k = 0; k < 9; k++) {
      // only arguments right after it (spaces aside): {…} and [ … ]
      const save = this.i;
      while (this.s[this.i] === ' ' || this.s[this.i] === '\t') this.i++;
      const c = this.s[this.i];
      if (c === '[') { if (!this.opt()) { this.i = save; break; } continue; }
      if (c === '{') { parts.push(this.argHtml()); continue; }
      if (c === '*' && k === 0) { this.i++; continue; }
      this.i = save;
      break;
    }
    const tip = escapeHtml(`\\${name}: not known here`);
    if (!parts.length) {
      this.skipWordSpace();
      out.html(`<span class="ltx-unknown" title="${tip}">\\${escapeHtml(name)}</span>`);
      return;
    }
    out.html(`<span class="ltx-unknowncmd" title="${tip}">${parts.filter(Boolean).join(' ')}</span>`);
  }

  /** The next argument's content, as text in the paragraph. */
  content(out) {
    out.html(this.argHtml());
  }

  /** \textbf{…} and the like. */
  format(name, out) {
    const f = FORMATS[name];
    if (name === 'foreignlanguage') { this.opt(); this.arg(); }
    if (name === 'makebox' || name === 'parbox' || name === 'framebox') { this.opt(); this.opt(); this.opt(); if (name === 'parbox') this.arg(); }
    if (f === null || typeof f === 'object') { out.html(this.argHtml(f)); return; }
    switch (f) {
      case 'emph': case 'normal': out.html(this.argHtml(f)); return;
      case 'sup': out.html(`<sup>${this.argHtml()}</sup>`); return;
      case 'sub': out.html(`<sub>${this.argHtml()}</sub>`); return;
      case 'u': out.html(`<u>${this.argHtml()}</u>`); return;
      case 's': out.html(`<del>${this.argHtml()}</del>`); return;
      case 'mark': out.html(`<mark>${this.argHtml()}</mark>`); return;
      case 'box': out.html(`<span class="ltx-box">${this.argHtml()}</span>`); return;
      case 'phantom': this.argHtml(); out.space(); return;
      case 'drop': this.arg(); return;
      case 'enquote': case 'uv': {
        const [o, c] = this.ctx.lang === 'en' ? ['“', '”'] : ['„', '“'];
        out.html(`${o}${this.argHtml()}${c}`);
        return;
      }
      default: out.html(this.argHtml());
    }
  }

  // ---- references

  /** A mark for what is known only at the end (a reference, a citation, the contents). */
  pending(what) {
    this.ctx.pending.push(what);
    return `${MARK_OPEN}${this.ctx.pending.length - 1}${MARK_CLOSE}`;
  }

  /** \label{key} for `ref` ({num, id, kind, name}); false if the key was taken (LaTeX keeps the last; the first is kept here). */
  defineLabel(key, ref) {
    const labels = this.ctx.labels;
    if (labels.has(key)) {
      this.ctx.duplicates.add(key);
      return false;
    }
    labels.set(key, { num: ref.num ?? '', id: ref.id, kind: ref.kind, name: ref.name ?? '' });
    return true;
  }

  link(url, label) {
    const u = String(url).trim();
    if (!u || !safeUrl(u)) return label;
    return `<a href="${escapeHtml(u)}">${label}</a>`;
  }

  // ---- headings

  heading(level, out, at) {
    const ctx = this.ctx;
    const star = this.star();
    const short = this.opt();
    const r = this.arg();
    if (!r) return;
    const n = LEVELS[level];
    if (level === 'chapter' && ctx.chapters) this.flushNotes(out, at);
    let number = '';
    if (!star && n <= ctx.secnumdepth) {
      ctx.counters.step(level);
      number = ctx.counters.the(level);
    }
    const inLink = ctx.inLink;
    const html = this.inline(r[0], r[1]);
    const shortHtml = short ? this.inline(short[0], short[1]) : null;
    ctx.inLink = inLink;
    const plain = stripTags(html).replace(/&[^;]+;/g, ' ').trim();
    let slug = slugify(plain) || `${level}`;
    const k = ctx.slugs.get(slug) ?? 0;
    ctx.slugs.set(slug, k + 1);
    if (k) slug += `-${k}`;
    const id = `${ID_PREFIX}ltx-sec-${slug}`;
    ctx.lastRef = { num: number, id, kind: ctx.inAppendix && level === (ctx.chapters ? 'chapter' : 'section') ? 'appendix' : level };
    ctx.headings.push({ level, number, html: shortHtml ?? html, id, toc: !star && n <= ctx.tocdepth });
    const tag = HEADING_TAG[level];
    let head;
    if (level === 'chapter' || level === 'part') {
      const word = level === 'part' ? ctx.words.part : ctx.inAppendix ? ctx.words.appendix : ctx.words.chapter;
      head = number ? `<span class="ltx-chapname">${escapeHtml(`${word} ${number}`)}</span>` : '';
    } else head = number ? `<span class="ltx-secnum">${escapeHtml(number)}</span>` : '';
    out.block(`<${tag} class="ltx-h ltx-${level}" id="${id}"${this.attr(at)}>${head}${html}</${tag}>`);
  }

  appendix() {
    const ctx = this.ctx;
    ctx.inAppendix = true;
    const top = ctx.chapters ? 'chapter' : 'section';
    ctx.counters.set(top, 0);
    ctx.counters.reset(top);
    ctx.counters.get(top).fmt = 'Alph';
  }

  // ---- footnotes

  footnote(name, out) {
    const ctx = this.ctx;
    if (name === 'thanks') {
      const r = this.arg();
      if (!r) return;
      const n = ++ctx.thanks;
      const mark = THANKS_MARKS[(n - 1) % THANKS_MARKS.length];
      out.html(this.noteMark(mark, this.noteText(r)));
      return;
    }
    const o = this.optText();
    if (name === 'footnotemark') {
      if (o === null) ctx.counters.step('footnote');
      const num = o ?? ctx.counters.the('footnote');
      out.html(`<sup class="ltx-fnref">${escapeHtml(num)}</sup>`);
      return;
    }
    const r = this.arg();
    if (!r) return;
    if (name === 'footnotetext') {
      const num = o ?? ctx.counters.the('footnote');
      ctx.notes.push({ num, id: `${ID_PREFIX}ltx-fn-${++ctx.noteSeq}`, ref: null, html: this.noteText(r) });
      return;
    }
    if (o === null) ctx.counters.step('footnote');
    const num = o ?? ctx.counters.the('footnote');
    out.html(this.noteMark(num, this.noteText(r, num)));
  }

  /** The footnote's text, its \label's its own. */
  noteText(r, num = '') {
    const ctx = this.ctx;
    const last = ctx.lastRef;
    ctx.lastRef = { num, id: null, kind: 'footnote' };
    const inLink = ctx.inLink;
    ctx.inLink = false;
    const h = this.blocks(r[0], r[1]).join('');
    ctx.inLink = inLink;
    ctx.lastRef = last;
    return h;
  }

  noteMark(num, html) {
    const ctx = this.ctx;
    const k = ++ctx.noteSeq;
    const id = `${ID_PREFIX}ltx-fn-${k}`;
    const ref = `${ID_PREFIX}ltx-fnref-${k}`;
    ctx.notes.push({ num, id, ref, html });
    if (ctx.inLink) return `<sup class="ltx-fnref">${escapeHtml(num)}</sup>`;
    return `<sup class="ltx-fnref"><a href="${hrefOf(id)}" id="${ref}">${escapeHtml(num)}</a></sup>`;
  }

  /** The footnotes so far, as a block (at the end of the document, or of a chapter). */
  flushNotes(out, at) {
    const notes = this.ctx.notes;
    if (!notes.length) return;
    this.ctx.notes = [];
    const items = notes.map((f) => {
      const back = f.ref ? ` <a class="ltx-fnback" href="${hrefOf(f.ref)}" aria-label="back">↩</a>` : '';
      return `<div class="ltx-fn" id="${f.id}"><span class="ltx-fnnum">${escapeHtml(f.num)}</span><div class="ltx-fnbody">${f.html}${back}</div></div>`;
    });
    out.block(`<div class="ltx-footnotes"${this.attr(at)}>${items.join('')}</div>`);
  }

  // ---- the title

  titleBlock(at) {
    const ctx = this.ctx;
    const { title, author, date, subtitle } = ctx.meta;
    const inl = (r) => (r ? this.inline(r[0], r[1]) : '');
    let authors = '';
    if (author) {
      const h = inl(author);
      authors = h.split('<span class="ltx-and"></span>').map((a) => a.trim()).filter(Boolean).map((a) => `<span class="ltx-author">${a}</span>`).join('');
    }
    const d = date ? inl(date) : escapeHtml(this.today());
    const row = (cls, h) => (h ? `<div class="${cls}">${h}</div>` : '');
    const block = `<div class="ltx-titleblock"${this.attr(at)}>${row('ltx-title', inl(title))}${row('ltx-subtitle', inl(subtitle))}${row('ltx-authors', authors)}${row('ltx-date', d)}</div>`;
    return block;
  }

  today() {
    const d = this.ctx.today;
    const w = this.ctx.words;
    const months = w.months || WORDS.english.months;
    if (this.ctx.lang === 'en' || !w.months) return `${months[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
    return `${d.getDate()}. ${months[d.getMonth()]} ${d.getFullYear()}`;
  }

  // ---- packages, language

  usePackage(o, p) {
    const pkgs = p.split(',').map((x) => x.trim());
    const ctx = this.ctx;
    if (pkgs.includes('babel') && o) {
      const langs = o.split(',').map((x) => x.trim().replace(/^main=/, '')).filter(Boolean);
      const main = o.split(',').map((x) => x.trim()).find((x) => x.startsWith('main='));
      this.setLanguage(main ? main.slice(5) : langs[langs.length - 1]);
      ctx.langFixed = true;
    }
    if (pkgs.includes('czech')) this.setLanguage('czech');
    if (pkgs.includes('polyglossia')) ctx.langFixed = false;
  }

  setLanguage(l) {
    const name = String(l || '').trim();
    if (!name) return;
    const ctx = this.ctx;
    const babel = Object.hasOwn(BABEL, name.toLowerCase()) ? BABEL[name.toLowerCase()] : name;
    if (!Object.hasOwn(WORDS, babel)) return;
    ctx.words = { ...WORDS.english, ...WORDS[babel] };
    ctx.lang = NAMED_LANG[babel] ?? Object.keys(BABEL).find((k) => BABEL[k] === babel) ?? 'en';
  }

  // ---- theorems

  newTheorem() {
    const ctx = this.ctx;
    const star = this.star();
    const name = this.argText().trim();
    const shared = this.optText();
    const title = this.arg();
    const within = this.optText();
    if (!name) return;
    let counter = null;
    if (!star) {
      if (shared !== null && shared.trim()) counter = shared.trim();
      else {
        counter = name;
        ctx.counters.def(name, within ? within.trim() : null);
      }
    }
    ctx.theorems.set(name, { title, counter, style: ctx.thmStyle });
  }

  // ---- environments

  environment(out, at, opts) {
    const ctx = this.ctx;
    const name = this.envName();
    const pair = this.envs.get(at);
    let end = this.end;
    let after = this.end;
    if (pair && pair.end <= this.end) { end = pair.end; after = pair.after; }
    const body = this.i;
    const last = ctx.lastRef;
    const style = this.style;
    let resume = false;
    try {
      resume = this.env(name, body, end, out, at, !!pair) === 'resume';
    } finally {
      ctx.lastRef = last;
      this.style = style;
    }
    if (resume) this.i = body;
    else this.i = Math.max(this.i, after);
  }

  /** The environment `name`, its body [a, b) (this.i at a: its arguments are read from there). */
  env(name, a, b, out, at, closed) {
    const ctx = this.ctx;
    if (this.depth > MAX_DEPTH) { out.text(this.raw(a, b)); return; }
    if (VERBATIM_ENVS.has(name)) return this.verbatim(name, a, b, out, at);
    if (MATH_ENVS.has(name)) {
      if (!closed) { out.html(`<span class="ltx-error" title="${escapeHtml(`\\begin{${name}} without its \\end`)}">\\begin{${escapeHtml(name)}}</span>`); return 'resume'; }
      const tex = this.raw(a, b);
      this.i = b;
      if (name === 'math') { out.html(this.inlineMath(tex)); return; }
      this.display(out, tex, at, name);
      return;
    }
    if (LIST_ENVS.has(name)) return this.list(name, b, out, at);
    if (TABLE_ENVS.has(name)) return out.block(this.tabular(name, b, at));
    if (Object.hasOwn(FLOAT_ENVS, name)) return this.float(name, b, out, at);
    if (Object.hasOwn(SUB_FLOATS, name)) return this.subfloat(name, b, out, at);
    if (QUOTES.has(name)) {
      const blocks = this.blocks(this.i, b);
      out.block(`<blockquote class="ltx-${name}"${this.attr(at)}>${blocks.join('')}</blockquote>`);
      return;
    }
    if (Object.hasOwn(ALIGNS, name)) {
      const st = this.style;
      this.style = restyle(st, { align: ALIGNS[name] });
      const blocks = this.blocks(this.i, b);
      this.style = st;
      out.block(`<div class="ltx-env-${name} ltx-${ALIGNS[name]}"${this.attr(at)}>${blocks.join('')}</div>`);
      return;
    }
    if (name === 'abstract') {
      const blocks = this.blocks(this.i, b);
      out.block(`<div class="ltx-abstract"${this.attr(at)}><div class="ltx-abstract-title">${escapeHtml(ctx.words.abstract)}</div>${blocks.join('')}</div>`);
      return;
    }
    if (name === 'proof') {
      const title = this.opt();
      const head = title ? this.inline(title[0], title[1]) : escapeHtml(ctx.words.proof);
      const blocks = this.blocks(this.i, b);
      const qed = '<span class="ltx-qed" aria-label="end of proof">∎</span>';
      out.block(`<div class="ltx-proof"${this.attr(at)}>${runIn(blocks, `<span class="ltx-proofhead">${head}.</span> `, qed)}</div>`);
      return;
    }
    if (ctx.theorems.has(name) || THEOREM_GUESS.has(name.replace(/\*$/, ''))) return this.theorem(name, b, out, at);
    if (name === 'thebibliography') return this.bibliography(b, out, at);
    if (name === 'tikzpicture' && ctx.tikz) {
      const o = this.opt();
      const pic = this.tikzPicture(o ? this.raw(o[0], o[1]) : '', this.raw(this.i, b), out.isBlock ? '' : 'inline');
      if (pic) {
        out.block(out.isBlock ? `<div class="ltx-tikzpic"${this.attr(at)}${pic.partial ? ' title="Parts of this TikZ picture are not drawn here"' : ''}>${pic.svg}</div>` : pic.svg);
        this.i = b;
        return;
      }
    }
    if (PICTURES.has(name)) {
      out.block(`<div class="ltx-placeholder"${this.attr(at)} title="${escapeHtml(`\\begin{${name}}: not drawn here`)}">${escapeHtml(name === 'tikzpicture' || name === 'tikzcd' ? 'TikZ picture' : `${name}`)} (not drawn here)</div>`);
      this.i = b;
      return;
    }
    if (name === 'minipage') {
      this.opt(); this.opt(); this.opt();
      const w = this.width(this.argText());
      const blocks = this.blocks(this.i, b);
      out.html(`<div class="ltx-minipage"${w ? ` data-jb-width="${w}"` : ''}${this.attr(at)}>${blocks.join('')}</div>`);
      this.ctx.blockSeq++;
      return;
    }
    if (name === 'multicols' || name === 'multicols*') {
      const n = Math.max(1, Math.min(4, parseInt(this.argText(), 10) || 2));
      this.opt();
      const blocks = this.blocks(this.i, b);
      out.block(`<div class="ltx-multicols ltx-cols-${n}"${this.attr(at)}>${blocks.join('')}</div>`);
      return;
    }
    if (name === 'frame') {
      this.opt();
      this.opt();
      const blocks = this.blocks(this.i, b);
      out.block(`<section class="ltx-frame"${this.attr(at)}>${blocks.join('')}</section>`);
      return;
    }
    if (Object.hasOwn(DECLARATIONS, name)) {
      const st = this.style;
      this.style = restyle(st, DECLARATIONS[name]);
      const blocks = this.blocks(this.i, b);
      this.style = st;
      out.block(`<div class="ltx-env"${this.attr(at)}>${blocks.join('')}</div>`);
      return;
    }
    if (name === 'otherlanguage' || name === 'otherlanguage*' || name === 'spacing' || name === 'adjustbox' || name === 'tcolorbox' || name === 'mdframed') this.opt();
    if (name === 'otherlanguage' || name === 'otherlanguage*' || name === 'spacing' || name === 'adjustbox') this.arg();
    if (name === 'document' || PLAIN_ENVS.has(name)) {
      const blocks = this.blocks(this.i, b);
      out.block(`<div class="ltx-env"${this.attr(at)}>${blocks.join('')}</div>`);
      return;
    }
    // one it does not know: its content, its name in the tooltip
    const blocks = this.blocks(this.i, b);
    out.block(`<div class="ltx-env ltx-unknownenv"${this.attr(at)} title="${escapeHtml(`\\begin{${name}}: not known here, its content shown`)}">${blocks.join('')}</div>`);
  }

  verbatim(name, a, b, out, at) {
    let lang = '';
    if (name === 'lstlisting') {
      const o = this.optText();
      const m = o && /(?:^|,)\s*language\s*=\s*(?:\[[^\]]*\])?\s*\{?([\w+#.-]+)/.exec(o);
      if (m) lang = m[1];
    }
    if (name === 'minted') {
      this.opt();
      lang = this.argText().trim();
    }
    // (a language's name only: it becomes a class)
    if (!/^[\w+#.-]{1,40}$/.test(lang)) lang = '';
    if (name === 'Verbatim' || name === 'BVerbatim' || name === 'LVerbatim') this.opt();
    let code = this.raw(this.i, b);
    // the \begin line's rest, and the \end line's start, are not the text's
    code = code.replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '');
    const hl = lang ? highlight(code, lang.toLowerCase()) : null;
    const cls = lang ? ` class="language-${escapeHtml(lang.toLowerCase())}"` : '';
    out.block(`<pre class="ltx-verbatim"${this.attr(at)}><code${cls}>${hl ?? escapeHtml(code)}\n</code></pre>`);
    this.i = b;
  }

  theorem(name, b, out, at) {
    const ctx = this.ctx;
    let t = ctx.theorems.get(name);
    if (!t) {
      // used, never defined (a chapter read without its preamble): as amsthm would with \newtheorem
      const base = name.replace(/\*$/, '');
      const starred = name.endsWith('*');
      if (!starred && !ctx.counters.has(base)) ctx.counters.def(base);
      t = { title: null, label: base[0].toUpperCase() + base.slice(1), counter: starred ? null : base, style: UPRIGHT_GUESS.has(base) ? 'definition' : 'plain' };
      ctx.theorems.set(name, t);
    }
    const note = this.opt();
    let num = '';
    if (t.counter) {
      ctx.counters.step(t.counter);
      num = ctx.counters.the(t.counter);
    }
    const title = t.title ? this.inline(t.title[0], t.title[1]) : escapeHtml(t.label);
    ctx.lastRef = { num, id: null, kind: 'theorem', name: stripTags(title) };
    const noteHtml = note ? ` (${this.inline(note[0], note[1])})` : '';
    const style = t.style === 'definition' || t.style === 'remark' ? t.style : 'plain';
    const head = style === 'remark' ? `<em>${title}${num ? ` ${escapeHtml(num)}` : ''}</em>${noteHtml}.` : `<strong>${title}${num ? ` ${escapeHtml(num)}` : ''}</strong>${noteHtml}<strong>.</strong>`;
    const blocks = this.blocks(this.i, b);
    out.block(`<div class="ltx-thm ltx-thm-${style}"${this.attr(at)}>${runIn(blocks, `<span class="ltx-thmhead">${head}</span> `, '')}</div>`);
  }

  // ---- lists

  list(name, b, out, at) {
    const ctx = this.ctx;
    const kind = /enum/.test(name) ? 'enumerate' : /desc/.test(name) ? 'description' : name === 'list' ? 'list' : 'itemize';
    let template = null;
    let start = 1;
    if (name === 'list') { this.arg(); this.arg(); }
    const o = this.optText();
    if (o !== null) {
      const label = /(?:^|,)\s*label\s*=\s*(\{[^]*\}|[^,]*)/.exec(o);
      const st = /(?:^|,)\s*start\s*=\s*(-?\d+)/.exec(o);
      if (st) start = +st[1];
      if (label) template = label[1].replace(/^\{([^]*)\}$/, '$1');
      else if (kind === 'enumerate' && /[1aAiI]/.test(o) && !/=/.test(o)) template = o;
    }
    const level = kind === 'enumerate' ? ++ctx.enumDepth : kind === 'itemize' ? ++ctx.itemDepth : 0;
    const items = [];
    let n = start - 1;
    try {
      // what is before the first \item (settings, mostly): shown only if it is text
      const first = this.nextItem(b, 'item');
      const pre = this.blocks(this.i, first);
      if (pre.length) items.push({ at: this.i, label: '', blocks: pre, custom: true });
      this.i = first;
      while (this.i < b) {
        const itemAt = this.i;
        this.i += 5; // \item
        const lab = this.opt();
        let label;
        let num = '';
        if (lab) label = this.inline(lab[0], lab[1]);
        else if (kind === 'enumerate') {
          n++;
          num = enumLabel(template, level, n, false);
          label = escapeHtml(enumLabel(template, level, n, true));
          ctx.enumRefs[level] = num;
        } else if (kind === 'itemize') label = ITEM_MARKS[Math.min(level, 4) - 1] ?? '•';
        else label = '';
        const ref = kind === 'enumerate' && !lab ? itemRef(ctx.enumRefs, level) : '';
        ctx.lastRef = { num: ref, id: null, kind: 'item' };
        const bodyStart = this.i;
        const end = this.nextItem(b, 'item');
        const blocks = this.blocks(bodyStart, end);
        this.i = end;
        items.push({ at: itemAt, label, blocks, custom: !!lab });
      }
    } finally {
      if (kind === 'enumerate') ctx.enumDepth--;
      if (kind === 'itemize') ctx.itemDepth--;
    }
    if (kind === 'description') {
      out.block(`<dl class="ltx-description"${this.attr(at)}>${items.map((it) => `<dt${this.attr(it.at)}>${it.label}</dt><dd>${it.blocks.join('')}</dd>`).join('')}</dl>`);
      return;
    }
    const tag = kind === 'enumerate' ? 'ol' : 'ul';
    out.block(`<${tag} class="ltx-list"${this.attr(at)}>${items.map((it) => `<li${this.attr(it.at)}><span class="ltx-itemlabel">${it.label}</span>${it.blocks.join('')}</li>`).join('')}</${tag}>`);
  }

  /**
   * Where the next `\item` (or `\bibitem`) of this list is, from this.i (or `b`): not inside
   * a group or an environment (a nested list's are its own).
   */
  nextItem(b, word) {
    let stopAt = b;
    const s = this.s;
    let k = this.i;
    while (k < b) {
      const c = s[k];
      if (c === '{') { const q = this.brace[k]; k = q > 0 && q < b ? q + 1 : k + 1; continue; }
      if (c === '\\') {
        if (s.startsWith(word, k + 1) && !isLetter(s.charCodeAt(k + 1 + word.length))) { stopAt = k; break; }
        if (s.startsWith('begin', k + 1)) {
          const p = this.envs.get(k);
          if (p && p.after <= b) { k = p.after; continue; }
        }
        if (s.startsWith('verb', k + 1)) {
          const e = verbEnd(s, k + 5, 'verb');
          if (e) { k = e.end; continue; }
        }
        k += 2;
        continue;
      }
      k++;
    }
    return stopAt;
  }

  // ---- tables

  /** A column specification: [{align, wrap, left, right}]. */
  columns(spec) {
    const cols = [];
    let bar = 0;
    let k = 0;
    const s = spec;
    let guard = 0;
    while (k < s.length && guard++ < 2000) {
      const c = s[k];
      if (c === '|') { bar++; k++; continue; }
      if (c === '@' || c === '!' || c === '>' || c === '<') {
        k++;
        while (s[k] === ' ') k++;
        if (s[k] === '{') k = skipBraced(s, k);
        continue;
      }
      if (c === '*') {
        k++;
        const n = /^\{\s*(\d+)\s*\}/.exec(s.slice(k));
        if (n) {
          k += n[0].length;
          const e = skipBraced(s, k);
          const inner = s.slice(k + 1, e - 1);
          const rep = Math.min(+n[1], 40);
          const sub = this.columns(inner.repeat(rep).slice(0, 2000));
          if (sub.length && bar) sub[0].left = true;
          bar = 0;
          cols.push(...sub);
          k = e;
          continue;
        }
        continue;
      }
      if (/[lcrLCRSXpmbJYZDQ]/.test(c)) {
        const align = /[cCSZ]/.test(c) ? 'c' : /[rRY]/.test(c) ? 'r' : 'l';
        const col = { align, wrap: /[pmbXLCRJQ]/.test(c), left: bar > 0, right: false };
        k++;
        if (/[pmbwW]/.test(c) || c === 'D' || c === 'Q') {
          while (s[k] === ' ') k++;
          if (s[k] === '{') k = skipBraced(s, k);
          if (c === 'D') { if (s[k] === '{') k = skipBraced(s, k); if (s[k] === '{') k = skipBraced(s, k); }
        }
        if (c === 'Q' && s[k] === '[') { const e = s.indexOf(']', k); k = e < 0 ? s.length : e + 1; }
        bar = 0;
        cols.push(col);
        continue;
      }
      k++;
    }
    if (bar && cols.length) cols[cols.length - 1].right = true;
    return cols;
  }

  /** \begin{tabular}{…} … : a table. */
  tabular(name, b, at) {
    if (name === 'tabular*' || name === 'tabularx' || name === 'tabulary' || name === 'xtabular') this.arg();
    if (name === 'longtable' || name === 'longtable*' || name === 'array' || name === 'tabular' || name === 'tabular*' || name === 'NiceTabular') this.opt();
    if (name === 'tblr' || name === 'longtblr') this.opt();
    const spec = this.argText();
    const cols = name === 'tblr' || name === 'longtblr' ? this.columns((/colspec\s*=\s*\{([^]*)\}/.exec(spec)?.[1]) ?? spec) : this.columns(spec);
    const rows = this.splitTop(this.i, b, '\\\\');
    const html = [];
    let ruleAbove = '';
    const RULE = /^\s*\\(hline|toprule|midrule|bottomrule|cline|cmidrule|addlinespace|specialrule|endhead|endfirsthead|endfoot|endlastfoot|hdashline|Xhline|rowcolor|noalign|morecmidrules|tabucline|firsthline|lasthline)\b\*?(?:\[[^\]]*\])?(?:\([^)]*\))?(?:\{[^{}]*\})*/;
    for (let r = 0; r < rows.length; r++) {
      let [ra, rb] = rows[r];
      // the rules at the row's start belong to the line above it
      for (let g = 0; g < 50; g++) {
        while (ra < rb && /[\s\uE012]/.test(this.s[ra])) ra++;
        const m = RULE.exec(this.s.slice(ra, Math.min(rb, ra + 300)));
        if (!m) break;
        if (/^(?:hline|toprule|bottomrule|Xhline|firsthline|lasthline)$/.test(m[1])) ruleAbove = m[1] === 'hline' || m[1] === 'firsthline' || m[1] === 'lasthline' ? (ruleAbove === 'thick' ? 'thick' : 'rule') : 'thick';
        else if (m[1] === 'midrule' || m[1] === 'cline' || m[1] === 'cmidrule' || m[1] === 'hdashline') ruleAbove ||= 'rule';
        ra += m[0].length;
      }
      if (!this.raw(ra, rb).trim()) {
        if (r === rows.length - 1 && ruleAbove && html.length) html[html.length - 1] = html[html.length - 1].replace(/^<tr( class="([^"]*)")?/, (x, y, c) => `<tr class="${c ? `${c} ` : ''}ltx-rule-below${ruleAbove === 'thick' ? ' ltx-thick-below' : ''}"`);
        if (r < rows.length - 1) continue;
        continue;
      }
      const cells = this.splitTop(ra, rb, '&');
      let col = 0;
      const tds = cells.map(([ca, cb]) => {
        const save = [this.i, this.end];
        this.i = ca;
        this.end = cb;
        this.skipSpace();
        let span = 1;
        let align = cols[col]?.align ?? 'l';
        const c = cols[col];
        let left = c?.left;
        let right = c?.right;
        let ha = this.i;
        if (this.s.startsWith('\\multicolumn', this.i)) {
          this.i += 12;
          span = Math.max(1, Math.min(60, parseInt(this.argText(), 10) || 1));
          const sp = this.columns(this.argText());
          if (sp[0]) { align = sp[0].align; left = sp[0].left; right = sp[0].right; }
          const r2 = this.arg();
          ha = r2 ? r2[0] : this.i;
          cb = r2 ? r2[1] : cb;
        }
        [this.i, this.end] = save;
        const st = this.style;
        const inner = this.inline(ha, cb);
        this.style = st;
        col += span;
        const cls = [`ltx-${align}`];
        if (c?.wrap) cls.push('ltx-wrap');
        if (left) cls.push('ltx-vl');
        if (right) cls.push('ltx-vr');
        return `<td class="${cls.join(' ')}"${span > 1 ? ` colspan="${span}"` : ''}>${inner}</td>`;
      });
      const cls = ruleAbove ? ` class="ltx-rule-above${ruleAbove === 'thick' ? ' ltx-thick-above' : ''}"` : '';
      ruleAbove = '';
      html.push(`<tr${cls}${this.attr(ra)}>${tds.join('')}</tr>`);
    }
    this.i = b;
    return `<div class="ltx-tabular"${this.attr(at)}><table class="ltx-table"><tbody>${html.join('')}</tbody></table></div>`;
  }

  /** [a, b) split at `sep` (`\\` or `&`) where it is not inside a group, an environment or maths. */
  splitTop(a, b, sep) {
    const s = this.s;
    const out = [];
    let from = a;
    for (let k = a; k < b; k++) {
      const c = s[k];
      if (c === '{') { const q = this.brace[k]; if (q > k && q < b) k = q; continue; }
      if (c === '$') {
        const dd = s[k + 1] === '$';
        const e = s.indexOf(dd ? '$$' : '$', k + (dd ? 2 : 1));
        if (e > 0 && e < b) k = e + (dd ? 1 : 0);
        continue;
      }
      if (c === '\\') {
        const d = s[k + 1];
        if (sep === '\\\\' && d === '\\') {
          out.push([from, k]);
          k += 2;
          if (s[k] === '*') k++;
          const o = /^\s*\[[^\]\n]*\]/.exec(s.slice(k, k + 64));
          if (o && /\d/.test(o[0])) k += o[0].length;
          from = k;
          k--;
          continue;
        }
        if (sep === '\\\\' && s.startsWith('tabularnewline', k + 1)) { out.push([from, k]); k += 15; from = k; k--; continue; }
        if (d === 'b' && s.startsWith('begin', k + 1)) {
          const p = this.envs.get(k);
          if (p && p.after <= b) { k = p.after - 1; continue; }
        }
        k++;
        continue;
      }
      if (c === '&' && sep === '&') { out.push([from, k]); from = k + 1; }
    }
    out.push([from, b]);
    return out;
  }

  // ---- floats, captions, images

  float(name, b, out, at) {
    const ctx = this.ctx;
    const kind = FLOAT_ENVS[name];
    if (name === 'wrapfigure' || name === 'wraptable') { this.opt(); this.arg(); this.opt(); this.arg(); } else this.opt();
    const id = `${ID_PREFIX}ltx-float-${++ctx.floats}`;
    const outer = ctx.float;
    ctx.float = { kind, id, captioned: false };
    ctx.lastRef = { num: '', id, kind };
    let blocks;
    try {
      blocks = this.blocks(this.i, b);
    } finally {
      ctx.float = outer;
    }
    out.block(`<figure class="ltx-figure ltx-float-${kind}" id="${id}"${this.attr(at)}>${blocks.join('')}</figure>`);
  }

  subfloat(name, b, out, at) {
    const ctx = this.ctx;
    this.opt();
    this.opt();
    const w = this.width(this.argText());
    const outer = ctx.float;
    const id = `${ID_PREFIX}ltx-float-${++ctx.floats}`;
    ctx.float = { kind: SUB_FLOATS[name], id, sub: true, parent: outer };
    let blocks;
    try {
      blocks = this.blocks(this.i, b);
    } finally {
      ctx.float = outer;
    }
    out.html(`<div class="ltx-subfigure" id="${id}"${w ? ` data-jb-width="${w}"` : ''}${this.attr(at)}>${blocks.join('')}</div>`);
    ctx.blockSeq++;
  }

  caption(name, out, at) {
    const ctx = this.ctx;
    let kind = ctx.float?.kind ?? null;
    if (name === 'captionof') { this.star(); kind = this.argText().trim(); }
    if (name === 'subcaptionbox') this.star();
    const short = this.opt();
    const r = this.arg();
    if (!r) return;
    const words = ctx.words;
    let label = '';
    let num = '';
    const f = ctx.float;
    if (f?.sub || name === 'subcaption' || name === 'subcaptionbox') {
      const parent = f?.parent ?? ctx.float;
      const pkind = parent?.kind ?? 'figure';
      const sub = `sub${pkind}`;
      if (!ctx.counters.has(sub)) ctx.counters.def(sub, pkind, { prefix: false, fmt: 'alph' });
      ctx.counters.get(sub).v++;
      const letter = ctx.counters.the(sub);
      const pnum = parent && !parent.captioned ? nextValue(ctx.counters, pkind) : ctx.counters.the(pkind);
      num = `${pnum}${letter}`;
      label = `(${letter})`;
      ctx.lastRef = { num, id: f?.id ?? null, kind: pkind };
    } else if (kind) {
      if (!ctx.counters.has(kind)) ctx.counters.def(kind, ctx.chapters ? 'chapter' : null);
      ctx.counters.step(kind);
      num = ctx.counters.the(kind);
      const word = kind === 'figure' ? words.figure : kind === 'table' ? words.table : kind[0].toUpperCase() + kind.slice(1);
      label = `${word} ${num}:`;
      if (f) f.captioned = true;
      ctx.lastRef = { num, id: f?.id ?? null, kind };
    }
    const html = this.inline(r[0], r[1]);
    if (kind === 'figure' || kind === 'table') ctx.captions.push({ kind, num, html: short ? this.inline(short[0], short[1]) : html, id: f?.id ?? null });
    if (name === 'subcaptionbox') {
      const body = this.argHtml();
      out.html(`<div class="ltx-subfigure">${body}<div class="ltx-caption">${label ? `<span class="ltx-caplabel">${escapeHtml(label)}</span> ` : ''}${html}</div></div>`);
      ctx.blockSeq++;
      return;
    }
    out.block(`<div class="ltx-caption"${this.attr(at)}>${label ? `<span class="ltx-caplabel">${escapeHtml(label)}</span> ` : ''}${html}</div>`);
  }

  /** A width (0.5\textwidth, 5cm …) as a CSS length the page allows (preview.js sizeBlocks), or ''. */
  /** A TikZ picture (its options, its body) drawn by tikz.js: {svg, partial}, or null (a placeholder then). */
  tikzPicture(options, body, inline) {
    const ctx = this.ctx;
    const box = ctx.tikzBox;
    try {
      return ctx.tikz.renderTikz(body, {
        options, styles: ctx.tikzStyles, colours: ctx.tikzColours, inline: !!inline,
        ...(box?.width ? { width: box.width } : {}), ...(box?.scale ? { scale: box.scale } : {}),
      });
    } catch {
      return null; // (a bug of tikz.js's: the placeholder, not a broken page)
    }
  }

  width(w) {
    const m = /^\s*([\d.]*)\s*\\(?:textwidth|linewidth|columnwidth|hsize|paperwidth)\b/.exec(w);
    if (m) {
      const f = m[1] === '' ? 1 : parseFloat(m[1]);
      return Number.isFinite(f) ? `${Math.min(100, Math.round(f * 1000) / 10)}%` : '';
    }
    const u = /^\s*([\d.]+)\s*(cm|mm|in|pt|em|ex|bp)\b/.exec(w);
    if (u) {
      const em = { cm: 2.845, mm: 0.2845, in: 7.227, pt: 0.1, em: 1, ex: 0.43, bp: 0.1004 }[u[2]] * parseFloat(u[1]);
      return Number.isFinite(em) && em > 0 ? `${Math.min(60, Math.round(em * 10) / 10)}em` : '';
    }
    return '';
  }

  graphic(path, opt) {
    const p = path.trim().replace(/^"(.*)"$/, '$1');
    if (!p) return '';
    let attrs = '';
    const w = /(?:^|,)\s*width\s*=\s*([^,]+)/.exec(opt);
    const h = /(?:^|,)\s*height\s*=\s*([^,]+)/.exec(opt);
    const sc = /(?:^|,)\s*scale\s*=\s*([\d.]+)/.exec(opt);
    const ww = w ? this.width(w[1]) : sc ? `${Math.min(100, Math.round(parseFloat(sc[1]) * 1000) / 10)}%` : '';
    const hh = h ? this.width(h[1]) : '';
    if (ww) attrs += ` data-jb-width="${ww}"`;
    if (hh && hh.endsWith('em')) attrs += ` data-jb-height="${hh}"`;
    const dirs = ['', ...this.ctx.graphicspath.map((d) => d.replace(/\/?$/, '/'))];
    const hasExt = /\.[A-Za-z0-9]{2,4}$/.test(p.slice(p.lastIndexOf('/') + 1));
    if (hasExt && /\.(?:pdf|eps|ps)$/i.test(p) && dirs.length === 1) return noImage(p);
    const tries = [];
    for (const d of dirs) {
      if (hasExt) tries.push(d + p);
      else for (const e of ['png', 'jpg', 'jpeg', 'svg', 'gif', 'webp', 'pdf', 'eps']) tries.push(`${d}${p}.${e}`);
    }
    // (a path in the repository, or a web address)
    const ok = tries.filter((t) => safeUrl(t, true) && (!/^[a-z][a-z0-9+.-]*:/i.test(t) || /^https?:/i.test(t)));
    if (!ok.length) return noImage(p, false);
    const first = ok.find((t) => !/\.(?:pdf|eps|ps)$/i.test(t)) ?? ok[0];
    if (/\.(?:pdf|eps|ps)$/i.test(first)) return noImage(p);
    const tryAttr = ok.length > 1 ? ` data-ltx-try="${escapeHtml(ok.join('|'))}"` : '';
    return `<img class="ltx-img" src="${escapeHtml(first)}" alt="${escapeHtml(p)}"${tryAttr}${attrs}>`;
  }

  inputBlock(name, dir, f, at) {
    let path = (dir ? dir.replace(/\/?$/, '/') : '') + f.replace(/^"(.*)"$/, '$1');
    const listing = /listing|minted|verbatim/.test(name);
    if (!listing && !/\.[A-Za-z0-9]{1,5}$/.test(path.slice(path.lastIndexOf('/') + 1))) path += '.tex';
    const label = `\\${name}{${f}}`;
    const link = safeUrl(path) ? `<a href="${escapeHtml(path)}">${escapeHtml(label)}</a>` : escapeHtml(label);
    return `<div class="ltx-input"${this.attr(at)} title="${escapeHtml(`${path}: not read here; open it to see it`)}">${link}</div>`;
  }

  /** An included file not read in its place (prepare(): st.status), and why. */
  inputNote({ kind, path, label }, at) {
    // (a name with a colon in its first part would read as a scheme: it is a path)
    const rel = relPath(this.ctx.inc.mainDir, path);
    const href = /^[^/]*:/.test(rel) ? `./${rel}` : rel;
    const link = (text) => (safeUrl(href) ? `<a href="${escapeHtml(href)}">${escapeHtml(text)}</a>` : escapeHtml(text));
    const box = (cls, html, title) => `<div class="ltx-input ${cls}"${this.attr(at)} title="${escapeHtml(title)}">${html}</div>`;
    const why = (t) => ` <span class="ltx-inputwhy">${escapeHtml(t)}</span>`;
    switch (kind) {
      case 'loading': return box('ltx-loading', `loading ${escapeHtml(path)}…`, `${path}: being read from the repository`);
      case 'excluded': return box('ltx-excluded', link(label) + why('left out by \\includeonly'), `${path}: not in \\includeonly's list, so it contributes nothing`);
      case 'failed': return box('ltx-missing', link(label) + why('could not be read'), `${path}: could not be read from the repository`);
      case 'outside': return box('ltx-missing', escapeHtml(label) + why('outside the repository'), `${path}: not a path in the repository`);
      case 'missing': return box('ltx-missing', escapeHtml(label) + why('not found'), `${path}: no such file in the repository`);
      case 'cycle': return box('ltx-inputerror', link(label) + why(`${path} includes itself`), `${path} is being read already: reading it again would never end`);
      case 'deep': return box('ltx-inputerror', link(label) + why(`nested more than ${MAX_INCLUDE_DEPTH} files deep`), `${path}: not read, too deep`);
      default: return box('ltx-inputerror', link(label) + why('too much included'), `${path}: not read, the document includes too much`);
    }
  }

  // ---- the bibliography

  bibliography(b, out, at) {
    const ctx = this.ctx;
    this.arg(); // the widest label
    const items = [];
    this.i = this.nextItem(b, 'bibitem');
    while (this.i < b) {
      const itemAt = this.i;
      this.i += 8; // \bibitem
      let lab = this.optText();
      const key = this.argText().trim();
      const n = ++ctx.bibCount;
      // what an author–year citation needs: BibTeX's (bibtex.js), or natbib's label in a .bbl,
      // "Author(Year)Full authors"
      let meta = ctx.bibMeta?.get(key) ?? null;
      const nat = !meta && ctx.inBbl && lab !== null && /^\{?([^()]*)\(([^()]*)\)([\s\S]*?)\}?$/.exec(lab.trim());
      if (nat) {
        meta = { author: texToText(nat[1]), year: texToText(nat[2]) };
        lab = ctx.citeMode === 'authoryear' ? '' : null;
      }
      const label = lab ?? String(n);
      const id = idOf('bib', key || n);
      const end = this.nextItem(b, 'bibitem');
      const blocks = this.blocks(this.i, end);
      this.i = end;
      if (key && !ctx.bib.has(key)) {
        const tip = unescapeHtml(stripTags(blocks.join(' ').replace(/\uE010\d+\uE011/g, ''))).replace(PRIVATE, '').replace(/\s+/g, ' ').trim();
        ctx.bib.set(key, { label, id, tip, author: meta?.author ?? '', year: meta?.year ?? '' });
      }
      const shown = label ? `<span class="ltx-biblabel">[${escapeHtml(label)}]</span>` : '';
      items.push(`<div class="ltx-bibitem${label ? '' : ' ltx-nolabel'}" id="${escapeHtml(id)}"${this.attr(itemAt)}>${shown}<div class="ltx-bibbody">${blocks.join('')}</div></div>`);
    }
    const title = escapeHtml(ctx.chapters ? ctx.words.bibliography : ctx.words.references);
    const tag = ctx.chapters ? 'h1' : 'h2';
    const id = `${ID_PREFIX}ltx-sec-${slugify(title)}`;
    out.block(`<section class="ltx-bibliography"${this.attr(at)}><${tag} class="ltx-h ltx-${ctx.chapters ? 'chapter' : 'section'}" id="${id}">${title}</${tag}>${ctx.bibNote ?? ''}${items.join('')}</section>`);
    ctx.bibNote = null;
  }

  bibliographyNote(files, at) {
    const ctx = this.ctx;
    ctx.bibFiles = true;
    const title = escapeHtml(ctx.chapters ? ctx.words.bibliography : ctx.words.references);
    const tag = ctx.chapters ? 'h1' : 'h2';
    const list = files.split(',').map((f) => f.trim()).filter(Boolean).map((f) => (/\.bib$/.test(f) ? f : `${f}.bib`));
    const note = list.length ? `From ${list.map((f) => `<span class="ltx-tt">${escapeHtml(f)}</span>`).join(', ')}: BibTeX is not run here, so the citations show their keys.` : 'BibTeX is not run here, so the citations show their keys.';
    return `<section class="ltx-bibliography"${this.attr(at)}><${tag} class="ltx-h ltx-${ctx.chapters ? 'chapter' : 'section'}">${title}</${tag}><p class="ltx-note">${note}</p></section>`;
  }
}

/** The blocks of a theorem or a proof, its head run into the first paragraph, `tail` at the end of the last. */
function runIn(blocks, head, tail) {
  const out = blocks.slice();
  if (out.length && /^<p\b/.test(out[0])) out[0] = out[0].replace(/^<p\b([^>]*)>/, (m) => `${m}${head}`);
  else out.unshift(`<p>${head.trim()}</p>`);
  if (tail) {
    const k = out.length - 1;
    if (/<\/p>$/.test(out[k])) out[k] = out[k].replace(/<\/p>$/, ` ${tail}</p>`);
    else out.push(`<p class="ltx-qedline">${tail}</p>`);
  }
  return out.join('');
}

function noImage(p, pdf = true) {
  const why = pdf ? 'a PDF or PostScript image, which a browser does not show in a page' : 'not an image this page can show';
  return `<span class="ltx-noimg" title="${escapeHtml(`${p}: ${why}`)}">${escapeHtml(p)}</span>`;
}

/** Past the {…} at s[k] (s[k] is `{`), braces counted. */
function skipBraced(s, k) {
  let depth = 0;
  for (let j = k; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '{') depth++;
    else if (s[j] === '}' && --depth === 0) return j + 1;
  }
  return s.length;
}

/** What `name` would read once stepped (a subfigure's figure, before its caption). */
function nextValue(counters, name) {
  const c = counters.get(name);
  c.v++;
  const t = counters.the(name);
  c.v--;
  return t;
}

/** An enumerate's label at `level` for item `n`: as shown (`shown`), or as \ref gives it. */
function enumLabel(template, level, n, shown) {
  const style = ENUM_STYLES[Math.min(level, 4) - 1];
  const fmt = (k) => ({ 1: String(n), a: alpha(n), A: alpha(n).toUpperCase(), i: roman(n), I: roman(n).toUpperCase() }[k]);
  if (template) {
    const t = template.replace(/\{|\}/g, '');
    let done = false;
    const r = t.replace(/\\(arabic|alph|Alph|roman|Roman)\*?/g, (m, f) => { done = true; return FORMATTERS[f](n); });
    const v = done ? r : t.replace(/[1aAiI]/, (k) => fmt(k));
    if (shown) return v;
    return v.replace(/^[([]|[.)\]:]$/g, '');
  }
  const v = fmt(style[0]);
  if (!shown) return v;
  return style.length === 3 ? `${style[1]}${v}${style[2]}` : `${v}${style[1]}`;
}

/** What \ref gives for an enumerate's item: 1, 1a, 1(a)i, 1(a)iA (LaTeX's \p@enum…). */
function itemRef(refs, level) {
  const p = refs.slice(1, level + 1);
  if (level === 1) return p[0] ?? '';
  if (level === 2) return `${p[0]}${p[1]}`;
  if (level === 3) return `${p[0]}(${p[1]})${p[2]}`;
  return `${p[0]}(${p[1]})${p[2]}${p[3]}`;
}

// ---------------------------------------------------------------- the document

/**
 * A LaTeX document as HTML (see the head of this file). `opts.today`: the date \today is
 * (default: now). `opts.files`: the texts of the files it may include (path in the repository
 * → text; null: no such file; false: it could not be read), read in place of \input and its
 * kin (see "included files"), what is not there yet shown as loading; `opts.path`: the
 * document's own path, which their paths start from. Without `files`, an \input is a link.
 * `opts.report`, if given, is told which files it read (`used`), which it still needs
 * (`needs`) and where the packages it loads may be (`packages`), as latexIncludes() tells.
 * @param {string} source
 * @param {{today?: Date, files?: Object<string, string|null|false>|Map, path?: string, report?: object}} [opts]
 * @returns {string}
 */
export function renderLatex(source, opts = {}) {
  const src = cleanSource(source);
  const macros = new Map();
  const envs = new Map();
  const { text, verb, inc } = prepare(src, macros, envs, opts.files ? { files: opts.files, path: opts.path ?? '' } : null);
  if (opts.report && inc) {
    opts.report.needs = [...inc.needs];
    opts.report.used = [...inc.used];
    opts.report.packages = [...inc.packages];
  }
  const { brace, envs: envPairs } = pairs(text, verb);

  const docBegin = /\\begin\s*\{document\}/.exec(text);
  const start = docBegin ? docBegin.index + docBegin[0].length : 0;
  const pair = docBegin ? envPairs.get(docBegin.index) : null;
  const end = pair ? pair.end : text.length;

  const ctx = {
    macros, counters: new Counters(), lastRef: { num: '', id: null, kind: 'text' }, labels: new Map(), duplicates: new Set(),
    pending: [], headings: [], captions: [], notes: [], noteSeq: 0, thanks: 0, slugs: new Map(), displays: 0, floats: 0, tocAnchors: 0,
    theorems: new Map(), thmStyle: 'plain', enumDepth: 0, itemDepth: 0, enumRefs: [], bib: new Map(), bibCount: 0, bibFiles: false,
    cited: new Set(), citeAll: false, citeMode: 'numeric', bibMeta: null, bibNote: null, inBbl: false, bibHtml: null, bibRead: false,
    meta: {}, words: { ...WORDS.english }, lang: 'en', langFixed: false, chapters: false, secnumdepth: 3, tocdepth: 3,
    graphicspath: [], inAppendix: false, inLink: false, float: null, blockSeq: 0, today: opts.today ?? new Date(),
    inc, segments: inc?.segments,
    // TikZ (tikz.js, given by the caller once loaded): the styles and colours defined so far
    tikz: opts.tikz ?? null, tikzStyles: [], tikzColours: new Map(), tikzBox: null,
  };
  const r = new Reader(text, brace, envPairs, ctx);

  // the class, before anything is numbered
  const dc = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}/.exec(text.slice(0, docBegin ? docBegin.index : Math.min(text.length, 20000)));
  // (a class of the repository's own: the standard one it loads)
  const cls = inc?.baseClass ?? (dc ? dc[2].trim() : '');
  ctx.chapters = dc ? CHAPTER_CLASSES.test(cls) : /\\chapter\*?\s*[[{]/.test(text);
  if (dc?.[1]) {
    const langs = dc[1].split(',').map((x) => x.trim()).filter((x) => Object.hasOwn(WORDS, x) || Object.hasOwn(NAMED_LANG, x));
    if (langs.length) r.setLanguage(langs[langs.length - 1]);
  }
  const C = ctx.counters;
  C.def('part', null, { fmt: 'Roman' });
  C.def('chapter');
  if (ctx.chapters) {
    ctx.secnumdepth = 2;
    ctx.tocdepth = 2;
    C.def('section', 'chapter');
    for (const k of ['equation', 'figure', 'table']) C.def(k, 'chapter');
    C.def('footnote', 'chapter', { prefix: false });
  } else {
    C.def('section');
    for (const k of ['equation', 'figure', 'table', 'footnote']) C.def(k);
  }
  C.def('subsection', 'section');
  C.def('subsubsection', 'subsection');
  C.def('paragraph', 'subsubsection');
  C.def('subparagraph', 'paragraph');

  // the preamble: what it sets
  if (docBegin) preamble(r, 0, docBegin.index);

  const blocks = r.blocks(start, end);
  // BibTeX's bibliography, now that all is cited
  if (inc?.bib) buildBibliography(ctx, inc, text, docBegin ? docBegin.index : 0);
  // the footnotes left, at the end
  const tail = new Out(r, true);
  r.at = end;
  r.flushNotes(tail, Math.max(start, Math.min(end, text.length - 1)));
  blocks.push(...tail.done());

  // (an eaten line's mark left in text read raw where an environment was crossed: nothing)
  const html = fill(ctx, blocks.join('\n'), true).replace(/\uE012/g, '').replace(/\uE013/g, '@');
  const lang = ctx.lang !== 'en' ? ` lang="${escapeHtml(ctx.lang)}"` : '';
  return `<div class="ltx-doc"${lang}>\n${html}\n</div>`;
}

/**
 * The bibliography BibTeX would make of the .bib files the document names (prepare(): inc.bib),
 * for its \bibliography's (\printbibliography's) mark: the main file's .bbl, if the repository
 * has one (what LaTeX prints, exactly); else the entries cited (bibtex.js), as the style
 * (\bibliographystyle, natbib's or biblatex's options) orders and labels them. Either is LaTeX,
 * read here as a document's thebibliography is (each \bibitem defines its key, with its full
 * text for the citations' tooltips), every block on the line of the \bibliography. Under its
 * heading, the files it is made from, each a link (or what became of it: loading, not found).
 */
function buildBibliography(ctx, inc, text, preambleEnd) {
  const bib = inc.bib;
  const pre = text.slice(0, preambleEnd);
  const style = /\\bibliographystyle\s*\{([^{}]*)\}/.exec(text);
  const options = (pkg) => {
    const m = new RegExp(`\\\\(?:usepackage|RequirePackage)\\s*(?:\\[([^\\]]*)\\])?\\s*\\{[^{}]*\\b${pkg}\\b[^{}]*\\}`).exec(pre);
    return m ? m[1] ?? '' : undefined;
  };
  const how = bibStyle(style ? style[1] : '', { biblatex: options('biblatex'), natbib: options('natbib') });
  ctx.citeMode = how.labels === 'authoryear' ? 'authoryear' : 'numeric';
  ctx.bibRead = !!(bib.bbl || bib.texts.length);
  let tex = '';
  let missing = [];
  if (bib.bbl) {
    const b = /\\begin\s*\{thebibliography\}/.exec(bib.bbl);
    const e = bib.bbl.lastIndexOf('\\end{thebibliography}');
    if (b) {
      tex = bib.bbl.slice(b.index, e > b.index ? e + 21 : undefined)
        // (natbib's and other styles' markup, which a .bbl defines in its \providecommand's)
        .replace(/\\(?:bibinfo|bibfield)\s*\{[^{}]*\}/g, '').replace(/\\BibitemShut\s*\{[^{}]*\}|\\BibitemOpen|\\urlprefix/g, '')
        .replace(/\\natexlab\s*\{([^{}]*)\}/g, '$1').replace(/\\doi\s*\{([^{}]*)\}/g, '\\url{https://doi.org/$1}');
    }
  } else if (bib.texts.length) {
    const r = bibliographyTex(bib.texts, { cited: [...ctx.cited], all: ctx.citeAll, style: how });
    tex = r.tex;
    missing = r.missing;
    ctx.bibMeta = r.meta;
  }
  // the files it is made from
  const link = (path, name) => {
    const rel = relPath(inc.mainDir, path);
    const href = /^[^/]*:/.test(rel) ? `./${rel}` : rel;
    return safeUrl(href) ? `<a class="ltx-bibfile" href="${escapeHtml(href)}" title="${escapeHtml(`open ${path}`)}">${escapeHtml(name)}</a>` : escapeHtml(name);
  };
  const files = bib.files.map((f) => {
    if (f.state === 'ok') return link(f.path, f.name);
    const why = { loading: 'loading…', missing: 'not found', failed: 'could not be read' }[f.state] ?? 'not in the repository';
    return `<span class="ltx-bibmissing">${escapeHtml(f.name)} <span class="ltx-inputwhy">${escapeHtml(why)}</span></span>`;
  });
  let note = files.length ? `From ${files.join(', ')}` : '';
  if (bib.bbl) note = `From ${link(bib.bblPath, bib.bblPath.slice(bib.bblPath.lastIndexOf('/') + 1))} (BibTeX's output)${files.length ? `, made from ${files.join(', ')}` : ''}`;
  if (missing.length) {
    note += `${note ? '. ' : ''}<span class="ltx-bibmissing">Not found: ${missing.slice(0, 20).map((k) => `<span class="ltx-tt">${escapeHtml(k)}</span>`).join(', ')}${missing.length > 20 ? ' …' : ''}</span>`;
  }
  ctx.bibNote = note ? `<p class="ltx-bibsrc">${note}</p>` : '';
  const mark = ctx.pending.find((x) => x.kind === 'bibliography');
  let html = '';
  if (tex) {
    const p = prepare(cleanSource(tex), ctx.macros, new Map());
    const { brace, envs } = pairs(p.text, p.verb);
    const r = new Reader(p.text, brace, envs, ctx);
    r.segs = [];
    const attr = mark ? mark.attr : '';
    r.attr = () => attr;
    ctx.inBbl = !!bib.bbl;
    try {
      html = r.blocks(0, p.text.length).join('');
    } finally {
      ctx.inBbl = false;
    }
  }
  if (!/class="ltx-bibliography"/.test(html)) {
    // (nothing cited, or the files not read yet: the heading and where it comes from)
    const title = escapeHtml(ctx.chapters ? ctx.words.bibliography : ctx.words.references);
    const tag = ctx.chapters ? 'h1' : 'h2';
    html = `<section class="ltx-bibliography"${mark ? mark.attr : ''}><${tag} class="ltx-h ltx-${ctx.chapters ? 'chapter' : 'section'}" id="${ID_PREFIX}ltx-sec-${slugify(title)}">${title}</${tag}>${ctx.bibNote}</section>${html}`;
  }
  ctx.bibNote = null;
  ctx.bibHtml = html;
}

/** The preamble [a, b): the commands that set something (the rest is not shown). */
function preamble(r, a, b) {
  const s = r.s;
  const WANT = /\\(documentclass|usepackage|RequirePackage|title|author|date|subtitle|newtheorem|theoremstyle|numberwithin|counterwithin|setcounter|graphicspath|setdefaultlanguage|setmainlanguage|selectlanguage|nocite|tikzset|tikzstyle|definecolor|colorlet)(?![A-Za-z])/g;
  const sink = new Out(r, false);
  WANT.lastIndex = a;
  for (let m; (m = WANT.exec(s)) && m.index < b;) {
    r.i = m.index + m[0].length;
    r.end = b;
    r.at = m.index;
    try {
      r.word(m[1], sink, m.index, {});
    } catch { /* (a broken command: the next) */ }
    WANT.lastIndex = Math.max(WANT.lastIndex, r.i);
  }
  r.i = 0;
  r.end = s.length;
}

const REF_WORDS = {
  en: { section: 'Section', subsection: 'Section', subsubsection: 'Section', chapter: 'Chapter', part: 'Part', appendix: 'Appendix', figure: 'Figure', table: 'Table', equation: 'Equation', item: 'item', footnote: 'footnote', paragraph: 'Paragraph' },
  cs: { section: 'Sekce', subsection: 'Sekce', subsubsection: 'Sekce', chapter: 'Kapitola', part: 'Část', appendix: 'Příloha', figure: 'Obrázek', table: 'Tabulka', equation: 'Rovnice', item: 'bod', footnote: 'poznámka', paragraph: 'Odstavec' },
  sk: { section: 'Sekcia', subsection: 'Sekcia', subsubsection: 'Sekcia', chapter: 'Kapitola', part: 'Časť', appendix: 'Dodatok', figure: 'Obrázok', table: 'Tabuľka', equation: 'Rovnica', item: 'bod', footnote: 'poznámka', paragraph: 'Odsek' },
};

// ---------------------------------------------------------------- the outline

const HEADING_LINE = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*(?:\[[^\]\n]*\])?\s*\{/g;

/**
 * The document's headings, for going to one (the quick switcher's `#`): {text, level (1 the
 * highest used), line (0-based)}, read line by line from the source (comments and verbatim
 * text aside), their titles as plain text.
 */
export function latexOutline(source) {
  const lines = String(source).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let verbatim = null;
  for (let n = 0; n < lines.length; n++) {
    let l = lines[n];
    if (verbatim) {
      if (l.includes(`\\end{${verbatim}}`)) verbatim = null;
      continue;
    }
    l = l.replace(/(^|[^\\])%.*$/, '$1');
    const v = /\\begin\s*\{(verbatim\*?|Verbatim|lstlisting|minted|comment|alltt)\}/.exec(l);
    if (v && !l.includes(`\\end{${v[1]}}`, v.index)) { verbatim = v[1]; continue; }
    HEADING_LINE.lastIndex = 0;
    for (let m; (m = HEADING_LINE.exec(l));) {
      let depth = 1;
      let k = HEADING_LINE.lastIndex;
      for (; k < l.length && depth; k++) {
        if (l[k] === '\\') { k++; continue; }
        if (l[k] === '{') depth++;
        else if (l[k] === '}') depth--;
      }
      const title = l.slice(HEADING_LINE.lastIndex, depth ? l.length : k - 1);
      const text = title.replace(/\\(?:label|footnote|thanks|index)\s*\{[^{}]*\}/g, '').replace(/\\[A-Za-z]+\*?\s*/g, '')
        .replace(/[{}$~]/g, (c) => (c === '~' ? ' ' : '')).replace(/\s+/g, ' ').trim();
      out.push({ text: text || m[1], level: LEVELS[m[1]], line: n });
      HEADING_LINE.lastIndex = k;
    }
  }
  const top = Math.min(...out.map((h) => h.level));
  return out.map((h) => ({ ...h, level: Math.min(6, h.level - top + 1) }));
}

/** `html` with its marks (Reader.pending) filled in; `links`: false inside a link (the contents). */
function fill(ctx, html, links, depth = 0) {
  return html.replace(/\uE010(\d+)\uE011/g, (m, k) => (depth > 3 ? '' : resolve(ctx, ctx.pending[+k], links, depth)));
}

/** What a mark (Reader.pending) stands for, now that the whole document is read. */
function resolve(ctx, p, links = true, depth = 0) {
  if (!p) return '';
  p = links ? p : { ...p, link: false };
  const undef = (key) => `<span class="ltx-undef" title="${escapeHtml(`undefined reference: ${key}`)}">??</span>`;
  const a = (id, text, cls) => (p.link && id ? `<a class="${cls}" href="${hrefOf(id)}">${text}</a>` : text);
  switch (p.kind) {
    case 'toc': return fill(ctx, tocHtml(ctx), false, depth + 1);
    case 'lof': case 'lot': return fill(ctx, captionList(ctx, p.kind === 'lof' ? 'figure' : 'table'), false, depth + 1);
    case 'cite': return citation(ctx, p);
    case 'bibliography': {
      if (ctx.bibDone) return '';
      ctx.bibDone = true;
      return fill(ctx, ctx.bibHtml ?? '', links, depth + 1);
    }
    case 'hyperref': {
      const l = ctx.labels.get(p.keys[0]);
      return fill(ctx, l ? a(l.id, p.label, 'ltx-ref') : p.label, links, depth + 1);
    }
    default: {
      const words = REF_WORDS[ctx.lang] ?? REF_WORDS.en;
      const out = p.keys.map((key, k) => {
        const l = ctx.labels.get(key);
        if (!l) return undef(key);
        let text = escapeHtml(l.num || '??');
        if (p.kind === 'eqref') text = `(${text})`;
        if (p.kind === 'pageref' || p.kind === 'cpageref') return a(l.id, '↑', 'ltx-ref ltx-pageref');
        if (p.kind === 'nameref') {
          const h = ctx.headings.find((x) => x.id === l.id);
          text = h ? fill(ctx, cleanTitle(h.html), false, depth + 1) : text;
        }
        if (/^(?:autoref|Autoref|cref|Cref|vref)$/.test(p.kind) && k === 0) {
          let w = l.kind === 'theorem' ? l.name : words[l.kind] ?? '';
          if (l.kind === 'equation') text = `(${text})`;
          if (p.kind === 'cref' && w && ctx.lang === 'en') w = l.kind === 'equation' ? 'eq.' : w.toLowerCase();
          if (w) text = `${escapeHtml(w)} ${text}`;
        }
        return a(l.id, text, 'ltx-ref');
      });
      return out.join(', ');
    }
  }
}

/**
 * A citation (\cite and its natbib and biblatex kin), now that the bibliography is known: each
 * key its entry's label (or author and year), a link to the entry whose tooltip is the entry's
 * full text; a key of no entry, LaTeX's [?] (its tooltip says which). Numeric: [1, 2],
 * \citet "Lengál et al. [1]"; author–year: \citep "(Lengál et al., 2021; Doe, 2020)", \citet
 * "Lengál et al. (2021)"; \citeauthor, \citeyear the one or the other.
 */
function citation(ctx, p) {
  if (!p.keys.length) return '';
  const cmd = p.cmd ?? 'cite';
  const before = p.before ? `${escapeHtml(p.before.replace(/~/g, '\u00a0'))} ` : '';
  const note = p.note ? `, ${escapeHtml(p.note.replace(/~/g, '\u00a0'))}` : '';
  if (!(ctx.bib.size > 0 || ctx.bibRead)) {
    // (no bibliography read: the keys, as written)
    const parts = p.keys.map((k) => `<span class="ltx-citekey">${escapeHtml(k)}</span>`);
    return `<span class="ltx-citation">[${before}${parts.join(', ')}${note}]</span>`;
  }
  const lower = (ctx.bibLower ??= new Map([...ctx.bib].map(([k, v]) => [k.toLowerCase(), v])));
  const look = (k) => ctx.bib.get(k) ?? lower.get(k.toLowerCase());
  const tip = (b) => (b.tip ? ` title="${escapeHtml(b.tip)}"` : '');
  const ln = (b, html) => (p.link ? `<a class="ltx-cite" href="${hrefOf(b.id)}"${tip(b)}>${html}</a>` : `<span class="ltx-cite"${tip(b)}>${html}</span>`);
  const unknown = (k) => `<span class="ltx-undef" title="${escapeHtml(`citation “${k}” not found in the bibliography`)}">?</span>`;
  const ay = ctx.citeMode === 'authoryear';
  const cap = /^[A-Z]/.test(cmd);
  const author = (b) => {
    const a = b.author || '';
    return cap ? a.charAt(0).toUpperCase() + a.slice(1) : a;
  };
  const items = p.keys.map((k) => ({ k, b: look(k) }));
  let html;
  if (/^(?:citeauthor|Citeauthor)$/.test(cmd)) {
    html = items.map(({ k, b }) => (b ? ln(b, escapeHtml(author(b) || b.label)) : unknown(k))).join(', ');
  } else if (/^(?:citeyear|citeyearpar|citedate)$/.test(cmd)) {
    html = items.map(({ k, b }) => (b ? ln(b, escapeHtml(b.year || b.label)) : unknown(k))).join(', ');
    if (cmd === 'citeyearpar') html = `(${before}${html}${note})`;
  } else if (/^(?:citet|Citet|textcite|Textcite)$/.test(cmd) || (ay && /^(?:cite|Cite)$/.test(cmd))) {
    html = items.map(({ k, b }, n) => {
      const pre = n === 0 ? before : '';
      const post = n === items.length - 1 ? note : '';
      if (!b) return `[${pre}${unknown(k)}${post}]`;
      const who = author(b);
      if (ay && who) return `${escapeHtml(who)} (${pre}${ln(b, escapeHtml(b.year))}${post})`;
      if (!ay && who) return `${escapeHtml(who)} [${pre}${ln(b, escapeHtml(b.label))}${post}]`;
      return `[${pre}${ln(b, escapeHtml(b.label || b.year))}${post}]`;
    }).join(', ');
  } else if (ay) {
    const parts = items.map(({ k, b }) => {
      if (!b) return unknown(k);
      return b.author ? `${escapeHtml(author(b))}, ${ln(b, escapeHtml(b.year))}` : ln(b, escapeHtml(b.label || b.year));
    });
    const inner = `${before}${parts.join('; ')}${note}`;
    html = /^(?:citealp|citealt|Citealp|Citealt)$/.test(cmd) ? inner : `(${inner})`;
  } else {
    const parts = items.map(({ k, b }) => (b ? ln(b, escapeHtml(b.label)) : unknown(k)));
    const inner = `${before}${parts.join(', ')}${note}`;
    html = /^(?:citealp|citealt|Citealp|Citealt|citenum)$/.test(cmd) ? inner : `[${inner}]`;
  }
  return `<span class="ltx-citation">${html}</span>`;
}

/** A heading's HTML for a list (the contents): no links, ids or footnote marks of its own. */
function cleanTitle(html) {
  return html.replace(/<sup class="ltx-fnref">[\s\S]*?<\/sup>/g, '').replace(/<\/?a\b[^>]*>/g, '').replace(/ id="[^"]*"/g, '');
}

function tocHtml(ctx) {
  const items = ctx.headings.filter((h) => h.toc).map((h) => `<li class="ltx-toc-${h.level}"><a href="${hrefOf(h.id)}">${h.number ? `<span class="ltx-tocnum">${escapeHtml(h.number)}</span>` : ''}${cleanTitle(h.html)}</a></li>`);
  return `<div class="ltx-toc-title">${escapeHtml(ctx.words.contents)}</div><ul>${items.join('')}</ul>`;
}

function captionList(ctx, kind) {
  const items = ctx.captions.filter((c) => c.kind === kind).map((c) => {
    const inner = `<span class="ltx-tocnum">${escapeHtml(c.num)}</span>${cleanTitle(c.html)}`;
    return `<li>${c.id ? `<a href="${hrefOf(c.id)}">${inner}</a>` : inner}</li>`;
  });
  return `<div class="ltx-toc-title">${escapeHtml(kind === 'figure' ? ctx.words.figures : ctx.words.tables)}</div><ul>${items.join('')}</ul>`;
}
