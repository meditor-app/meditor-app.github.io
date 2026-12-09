// A jimbeamer deck shown as slides: jimbeamer (https://github.com/ondrik/jimbeamer) turns
// Markdown into LaTeX Beamer slides, and this approximates what comes out, frame by frame,
// as HTML. Pure (no DOM), like markdown.js, whose renderer it uses for the Markdown in a frame.
// Written against jimbeamer 0.6.0.
//
// A document (`documentclass: article`, or any class but beamer: jimbeamer's other output, an
// article and nothing else since 0.6) is the same Markdown as one long page instead
// (renderDocument, below): headings are numbered sections, `@abstract` is lifted out to under
// the title, footnotes go to the end, columns are paracol's, `@note` is a box, theorems are
// amsthm's, and what jimbeamer refuses there — a `===` slide block, and what only a slide
// means (`\pause`, `\alert`, `@only`, `\begin{frame}`, an overlay where beamer would read one)
// — is shown as the error it is.
//
// What it reads, after jimbeamer's README (the converter, jimbeamer.py, is the ground truth):
//
// - the deck's metadata block (`---` … `---` on line 1): title, subtitle, author(s),
//   institute, date make the title slide (unless `titlepage: false`), `toc: true` an outline
//   slide, `aspectratio` (169 or 16:9, 1610, 149, 141, 54, 43, 32, 2013) and `fontsize` the
//   slides' shape and type, `theme` the look (jb-theme-<name>: whether frame titles sit in a
//   bar; for Madrid and its kind, an author | title | date footline and narrower margins; for
//   Warsaw and its kind, the sections above and author | title below), `highlight`, `highlight-plus` and `highlight-minus` the macros
//   `==x==`, `=+=x==` and `=-=x==` stand for, level by level (`===x==`, `=++=x==`: the second,
//   bold), `smart` the quotes, `section-titles` the separator slides, `lang` the language
//   (hyphenation, and babel's words: "Figure", "Part"); any key is a variable for `@if` /
//   `@ifnot` (`!` in front turns it round);
// - footnotes, `text[^label]` with `[^label]: …` anywhere: at the foot of the slide (set again
//   on a later slide, as jimbeamer does), at the end of a document;
// - comments: `%` lines, and an HTML comment that opens a line, through its `-->` line, are
//   taken out before anything reads the deck (so a list with one in it stays whole);
// - frames: a heading at the slide level (1), a thematic break (untitled), a `===` … `---`
//   block (title, label, options, part/section/subsection, if/ifnot), content before the first
//   heading; a heading's `{.fragile #label key=val}` (`.plain` drops the title bar and footline,
//   `.t` / `.b` / `.c` align the body, `.section` / `.subsection` / `.part` give a separator
//   slide); headings below the slide level stay inside the frame, as bold lines;
// - `@directives` up to `@end [name]`, a sibling `@column` or the frame's end (a heading, or a
//   `---` break at the margin): columns,
//   blocks and theorem-likes as titled boxes, `@center`, `@note` (a speaker's note, set
//   apart), `@alert`, overlays (`@only<2>`, `@uncover`, …: shown, with their overlay as a tag;
//   for these, text on the directive's line is where their content begins),
//   `@if` / `@ifnot` / `@else` (the branch the metadata selects; the other one dimmed, marked
//   "not in this build"), and any other name as a labelled box; `@preamble` is not shown;
//   a column's width is a fraction of the line (`@column 0.3`, `@column 30%`) or a length;
// - `\pausex` (and `\pause`, `\xpause`): everything is shown, with a marker where the next
//   overlay starts (in a document, where it is an error, marked as one);
// - raw LaTeX: maths in its four spellings, typeset as MathML (texmath.js)
//   (fractions, scripts, limits, fences, matrices, aligned …), the source as a tooltip;
//   inline macros such as \textbf, \emph, \alert, \hlbl and the other highlight colours,
//   \textcolor, \url, \href, \includegraphics, accents, ties, dashes; LaTeX's space (\vspace,
//   \hspace, \vfill, \hfill, \medskip …, \\[len], \rule) at its size; `\begin{…}`
//   environments: maths ones as display maths, tabular(x) as a table, itemize / enumerate /
//   description as lists, center / flushleft / flushright / quote as text; verbatim ones as
//   code. What it does not know (a package's \foo{…}, a tikzpicture) is shown as its LaTeX,
//   set apart, never dropped;
// - the deck's own macros (\newcommand, \def, \DeclareMathOperator …, texmacros.js): from
//   `header-includes`, the `@preamble` blocks, then the body as it is read, expanded in prose
//   and maths; a frame, an environment and a formula are groups, as in LaTeX, so what they
//   define ends with them; a line of definitions shows nothing, but what jimbeamer or LaTeX
//   would make of it otherwise (a `[2]{…}` read as a span, a `#1` in a frame not fragile);
// - Markdown with jimbeamer's additions: `==highlight==`, `[text]{.macro}`, lettered and
//   roman lists (`(a)`, `ii)`), an image's `{width=0.5 height=…}` (or `20%`), a lone image with alt
//   text as a figure with a caption; `%` lines are comments; a single `~` is a tie; a pipe
//   table as jimbeamer sets it, a booktabs tabular (a tabularx across the line, wrapping, when
//   a row is wide), its rows split at `|` before anything else is read.
//
// Every frame carries `data-line` (its first source line), and so does every top-level block
// in it, for scroll sync and task boxes. Document HTML goes through markdown.js (sanitizeHtml);
// everything else here is built from escaped text. Each scan is (near) linear.

import { renderMarkdown, escapeHtml, safeUrl, ID_PREFIX, LogMap, noFunctions, shiftLines } from './markdown.js';
import { texToMathML } from './texmath.js';
import { expandMacros, hasMacros, definitionEnd, macroEnd, ERR_OPEN, ERR_CLOSE } from './texmacros.js';

// ---------------------------------------------------------------- the deck's lines

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const FENCE = /^([ \t]*)(`{3,}|~{3,})(.*)$/;
const HEADING_ATTRS = /\s*\{((?:\s*[.#][-\w]+|\s*[-\w]+=[^{}\s]+)+)\s*\}\s*$/;
const DIRECTIVE = /^[ \t]*@([A-Za-z][-\w]*)(.*)$/;
const DIRECTIVE_END = /^[ \t]*@end(?:[ \t]+([A-Za-z][-\w]*))?[ \t]*$/;
const ELSE = /^[ \t]*@else[ \t]*$/;
const PREAMBLE = /^[ \t]*@preamble[ \t]*$/;
const PREAMBLE_END = /^[ \t]*@end(?:[ \t]+preamble)?[ \t]*$/;
const BEGIN = /^([ \t]*)\\begin\{([A-Za-z@*]+)\}/;
const COMMENT = /^[ \t]*%/;
const META_OPEN = /^===[ \t]*$/;
const META_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;
const BRACED = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`;
const MACRO_SRC = String.raw`\\[A-Za-z@]+\*?(?:<[^>\n]*>)?(?:\[[^\]\n]*\])?(?:${BRACED})*`;
// (a macro call where one starts: macroEnd(text, i, BRACED_Y), MACRO_SRC's end in linear time)
const BRACED_Y = new RegExp(BRACED, 'y');
const MACRO_LINE = new RegExp(String.raw`^[ \t]*(?:${MACRO_SRC}[ \t]*)+$`);
const PAUSE_NAMES = new Set(['pause', 'pausex', 'xpause']);
const LIST_MARK = /^(\s*)(\((\d{1,9}|[A-Za-z]|[ivxlcdm]{2,}|[IVXLCDM]{2,})\)|([A-Za-z]|[ivxlcdm]{2,}|[IVXLCDM]{2,})\))([ \t]+)/;

const VERBATIM_ENVS = new Set(['lstlisting', 'verbatim', 'Verbatim', 'alltt', 'minted', 'semiverbatim', 'comment']);
const MATH_ENVS = new Set(['equation', 'equation*', 'align', 'align*', 'gather', 'gather*', 'multline', 'multline*',
  'eqnarray', 'eqnarray*', 'displaymath', 'math', 'flalign', 'flalign*', 'alignat', 'alignat*']);
const TABLE_ENVS = new Set(['tabular', 'tabular*', 'tabularx', 'array', 'longtable', 'tabulary']);
const SLIDE_KEYS = new Set(['title', 'label', 'options', 'itemsep', 'part', 'section', 'subsection', 'if', 'ifnot']);
const FRAME_OPTIONS = new Set(['fragile', 'plain', 'allowframebreaks', 'shrink', 'squeeze', 'noframenumbering', 't', 'b', 'c']);
const SECTIONING = ['part', 'section', 'subsection'];
const THEOREMS = new Set('theorem lemma corollary definition example proof remark proposition claim fact observation conjecture'.split(' '));
const BLOCKS = new Set(['block', 'alertblock', 'exampleblock']);
const OVERLAYS = new Set(['only', 'uncover', 'visible', 'invisible', 'onlyenv', 'uncoverenv', 'visibleenv', 'invisibleenv', 'actionenv', 'overprint']);

// The slide's width and height in mm (beamer's), by `aspectratio`, as beamer spells it.
const ASPECT = { 2013: [130, 84.5], 1610: [160, 100], 169: [160, 90], 149: [140, 90], 141: [148.5, 105], 54: [125, 100], 43: [128, 96], 32: [135, 90] };
const COMMAND_DIRECTIVES = new Set(['note', 'alert', 'only', 'uncover', 'visible', 'invisible']);
const HTML_COMMENT_OPEN = /^[ \t]*<!--/;
const ABSTRACT_OPEN = /^[ \t]*@abstract[ \t]*$/;
const FOOT_DEF = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;
const FOOT_REF = /\[\^([^\]\s]+)\]/y;

// Documents (jimbeamer's DocumentRenderer): the sectioning commands from the top, the classes
// whose '#' is a \chapter, and those with no abstract environment (a quotation stands in).
const DOC_LEVELS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const DOC_TAGS = { part: 'h1', chapter: 'h1', section: 'h2', subsection: 'h3', subsubsection: 'h4', paragraph: 'h5', subparagraph: 'h6' };
const CHAPTER_CLASSES = new Set(['book', 'report', 'scrbook', 'scrreprt', 'memoir']);
const NO_ABSTRACT = new Set(['book', 'scrbook']);
// The theorem-likes are amsthm's, as the article template defines them: every one on one
// counter but the proof; definition and example in its definition style, remark in its remark
// style (upright), the rest in its plain style (italic).
const UPRIGHT_THEOREMS = new Set(['definition', 'example', 'remark']);

// What only a slide means, which a document refuses (jimbeamer's SLIDE_ONLY_COMMANDS,
// SLIDE_ONLY_ENVIRONMENTS, SLIDE_ONLY_DIRECTIVES and OVERLAY_COMMANDS): an article has no slides,
// and its template loads nothing of beamer's. An overlay counts after a command beamer reads one
// after (`\item<2>`, but `\ldots<3>` is prose), after any `\begin{…}`, on any directive, and as
// an option, `[<+->]`; to count, it holds a digit, a '+' or a '.'.
const SLIDE_ONLY_COMMANDS = new Set(`pause pausex xpause only uncover visible invisible alt temporal onslide
  action alert structure note againframe frametitle framesubtitle framezoom beamerdefaultoverlayspecification
  setbeamertemplate setbeamercolor setbeamerfont setbeamercovered setbeamersize usetheme usecolortheme
  usefonttheme useinnertheme useoutertheme backupbegin backupend`.split(/\s+/));
const SLIDE_ONLY_ENVIRONMENTS = new Set('frame onlyenv altenv overlayarea overprint actionenv visibleenv uncoverenv invisibleenv'.split(' '));
const SLIDE_ONLY_DIRECTIVES = new Set([...SLIDE_ONLY_ENVIRONMENTS, 'alert', 'only', 'uncover', 'visible', 'invisible']);
const OVERLAY_COMMANDS = new Set([...SLIDE_ONLY_COMMANDS, ...`item bibitem textbf textit textsl textrm textsf texttt
  textmd textup textsc textnormal emph color textcolor includegraphics hyperlink hypertarget label part section
  subsection subsubsection newcommand renewcommand newenvironment renewenvironment`.split(/\s+/)]);
const OVERLAY_SPEC = String.raw`<(?=[^<>\n]*[\d+.])[-+\d.,|()@ a-z]*>`;
const OVERLAY_AFTER = new RegExp(String.raw`\\(?:begin\{[^{}\n]*\}|([A-Za-z@]+)\*?)${OVERLAY_SPEC}`, 'g');
const OVERLAY_OPTION = new RegExp(String.raw`\[${OVERLAY_SPEC}\]`, 'g');
// What the preview reads an overlay by when it steps through a frame's slides (overlays.js):
// its mode, and its specification as written (nothing for what is no specification). Shown all
// at once, it changes nothing.
const ovData = (mode, spec = '') => {
  const s = spec.replace(/^<|>$/g, '');
  if (!/^[-+\d.,|()@ a-z:]*$/.test(s)) return '';
  return ` data-jb-mode="${mode}"${s ? ` data-jb-ov="${s}"` : ''}`;
};
const OV_MODES = { only: 'only', onlyenv: 'only', uncover: 'uncover', uncoverenv: 'uncover', visible: 'uncover', visibleenv: 'uncover',
  onslide: 'uncover', actionenv: 'uncover', invisible: 'invisible', invisibleenv: 'invisible' };
const LATEX_TOKEN = /\\(?:([A-Za-z@]+)|[\s\S])/g;
const LATEX_BEGIN = /\\begin\{([^{}\n]*)\}/g;

// `lang:` (a BCP 47 tag, or babel's own name) as babel's name, as jimbeamer's BABEL_LANGUAGES.
const BABEL = {
  en: 'english', 'en-us': 'american', 'en-gb': 'british', 'en-au': 'australian', 'en-ca': 'canadian', 'en-nz': 'newzealand',
  cs: 'czech', sk: 'slovak', pl: 'polish', sl: 'slovene', hr: 'croatian', sr: 'serbian', hu: 'magyar', ro: 'romanian',
  de: 'ngerman', 'de-at': 'naustrian', 'de-ch': 'nswissgerman', nl: 'dutch', fr: 'french', it: 'italian', es: 'spanish',
  ca: 'catalan', gl: 'galician', eu: 'basque', pt: 'portuguese', 'pt-br': 'brazilian', sv: 'swedish', da: 'danish', nb: 'norsk',
  no: 'norsk', nn: 'nynorsk', fi: 'finnish', is: 'icelandic', et: 'estonian', lt: 'lithuanian', lv: 'latvian', ga: 'irish',
  tr: 'turkish', el: 'greek', ru: 'russian', uk: 'ukrainian',
};
// The words babel puts on the page, in the languages it is most likely asked for (English otherwise).
const W = (abstract, contents, part, chapter, figure, proof) => ({ abstract, contents, part, chapter, figure, proof });
const WORDS = {
  english: W('Abstract', 'Contents', 'Part', 'Chapter', 'Figure', 'Proof'),
  czech: W('Abstrakt', 'Obsah', 'Část', 'Kapitola', 'Obrázek', 'Důkaz'),
  slovak: W('Abstrakt', 'Obsah', 'Časť', 'Kapitola', 'Obrázok', 'Dôkaz'),
  ngerman: W('Zusammenfassung', 'Inhaltsverzeichnis', 'Teil', 'Kapitel', 'Abbildung', 'Beweis'),
  french: W('Résumé', 'Table des matières', 'Partie', 'Chapitre', 'Figure', 'Démonstration'),
  spanish: W('Resumen', 'Índice', 'Parte', 'Capítulo', 'Figura', 'Demostración'),
  italian: W('Sommario', 'Indice', 'Parte', 'Capitolo', 'Figura', 'Dimostrazione'),
  polish: W('Streszczenie', 'Spis treści', 'Część', 'Rozdział', 'Rysunek', 'Dowód'),
  portuguese: W('Resumo', 'Conteúdo', 'Parte', 'Capítulo', 'Figura', 'Demonstração'),
};
for (const [k, v] of [['ngerman', ['naustrian', 'nswissgerman', 'german']], ['english', ['american', 'british', 'australian', 'canadian', 'newzealand']], ['portuguese', ['brazilian']]]) {
  for (const n of v) WORDS[n] = WORDS[k];
}
const FONT_SIZES = new Set([8, 9, 10, 11, 12, 14, 17, 20]);
// beamer's themes as their .sty files make them: the colour themes they load (in order), their
// inner theme and their outer theme. Those with a sidebar or a tree are drawn with the default
// outer theme's frame title, and those that change beamer's templates further (Szeged's lines,
// Singapore's fading headline) as far as their outer theme goes.
const THEMES = {
  default: ['', 'default', 'default'],
  annarbor: ['wolverine', 'rounded', 'infolines'],
  antibes: ['whale orchid', 'rectangles', 'tree'],
  bergen: ['orchid', 'rectangles', 'default'],
  berkeley: ['whale orchid', 'rectangles', 'sidebar'],
  berlin: ['whale orchid', 'rectangles', 'miniframes'],
  boadilla: ['rose dolphin', 'rounded', 'infolines'],
  cambridgeus: ['beaver', 'rounded', 'infolines'],
  copenhagen: ['whale orchid', 'rounded', 'split'],
  darmstadt: ['orchid whale', 'rounded', 'smoothbars'],
  dresden: ['whale', 'default', 'miniframes'],
  eastlansing: ['spruce', 'rounded', 'infolines'],
  frankfurt: ['orchid whale', 'rounded', 'smoothbars'],
  goettingen: ['', 'default', 'sidebar'],
  hannover: ['seahorse', 'circles', 'sidebar'],
  ilmenau: ['whale orchid', 'rounded', 'miniframes'],
  juanlespins: ['whale orchid', 'rounded', 'tree'],
  luebeck: ['whale orchid', 'rectangles', 'split'],
  madrid: ['whale orchid', 'rounded', 'infolines'],
  malmoe: ['whale', 'default', 'split'],
  marburg: ['whale', 'default', 'sidebar'],
  montpellier: ['', 'default', 'tree'],
  paloalto: ['orchid whale', 'rounded', 'sidebar'],
  pittsburgh: ['', 'circles', 'default'],
  rochester: ['whale orchid', 'rectangles', 'sidebar'],
  singapore: ['', 'default', 'miniframes'],
  szeged: ['', 'default', 'miniframes'],
  warsaw: ['orchid whale', 'rounded', 'shadow'],
  bars: ['whale', 'default', 'miniframes'],
  shadow: ['orchid whale', 'rounded', 'shadow'],
  split: ['whale', 'default', 'split'],
  sidebar: ['whale seahorse', 'default', 'sidebar'],
  tree: ['whale', 'default', 'tree'],
  metropolis: ['', 'metropolis', 'metropolis'],
};
// What each of beamer's colour themes sets (app.css: jb-c<part>-<theme>): the palettes the
// head- and footlines take their colours from (pal), titles (tl: the frame's, the title page's,
// a section page's), the frame title alone (ft), blocks (blk; bb: only their bodies), the text
// and the slide (txt), the structure colour (st), alerted (al) and example text (ex), and the
// squares numbered items are set in (ip). Of two that set a part, the later one wins.
const COLOR_THEMES = {
  whale: 'pal tl', dolphin: 'pal tl', seahorse: 'pal tl', beaver: 'pal tl ft al', crane: 'st pal tl blk',
  wolverine: 'pal tl ft al', spruce: 'pal tl ft al bb', albatross: 'txt st ex pal blk ip',
  beetle: 'txt st al pal blk tl ip', fly: 'txt st al pal blk ip', dove: 'txt st al ex pal blk ip',
  orchid: 'blk', rose: 'blk', lily: 'blk tl', default: '', structure: '', sidebartab: '',
};
// the colour themes whose titles have a background, and whose blocks have one (are boxes)
const TITLE_BG = new Set('whale seahorse beaver crane wolverine spruce'.split(' '));
const BLOCK_BG = new Set('crane albatross orchid rose'.split(' '));
// themes that set titles on a background of their own after their colour themes (CambridgeUS
// on white, AnnArbor on yellow), and outer themes whose frame title is a palette's
const THEME_TITLE_BG = new Set(['cambridgeus', 'annarbor']);
const BAR_OUTER = new Set(['smoothbars', 'shadow', 'metropolis']);
// themes whose block titles are the text's size (not \large), and those whose rounded boxes
// have a shadow
const BLOCK_TITLE_NORMAL = new Set('berlin berkeley frankfurt annarbor cambridgeus shadow antibes darmstadt juanlespins copenhagen luebeck ilmenau rochester paloalto warsaw'.split(' '));
const SHADOWED = new Set('boadilla madrid darmstadt annarbor juanlespins warsaw frankfurt paloalto cambridgeus shadow'.split(' '));
const FONT_THEMES = new Set(['serif', 'structurebold', 'structureitalicserif', 'structuresmallcapsserif']);

/**
 * How a deck's `theme`, `colortheme` and `fonttheme` look, as classes for app.css: the theme
 * (jb-theme-<name>), its inner and outer themes (jb-inner-, jb-outer-), for each part of the
 * colours the colour theme that set it last (jb-c<part>-<theme>), the font theme (jb-font-),
 * and whether the frame title is a bar (jb-bar), the title page's title a box (jb-tlbox) and
 * blocks boxes (jb-blkbox). A theme beamer does not have is drawn as the default one.
 * @returns {{theme: string, inner: string, outer: string, cls: string}}
 */
export function themeLook(meta) {
  const named = scalar(meta.theme).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
  const theme = Object.hasOwn(THEMES, named) ? named : 'default';
  const [colours, inner, outer] = THEMES[theme];
  const stack = colours.split(' ').filter(Boolean);
  for (const c of scalar(meta.colortheme).trim().toLowerCase().split(/[\s,]+/)) {
    // (\usecolortheme of one already loaded loads nothing)
    if (Object.hasOwn(COLOR_THEMES, c) && !stack.includes(c)) stack.push(c);
  }
  const last = {};
  for (const c of stack) for (const part of COLOR_THEMES[c].split(' ').filter(Boolean)) last[part] = c;
  const cls = [`jb-theme-${named || 'default'}`, `jb-inner-${inner}`, `jb-outer-${outer}`];
  for (const [part, c] of Object.entries(last)) cls.push(`jb-c${part}-${c}`);
  const font = scalar(meta.fonttheme).trim().toLowerCase();
  if (FONT_THEMES.has(font)) cls.push(`jb-font-${font}`);
  const titleBg = THEME_TITLE_BG.has(theme) || (last.tl ? TITLE_BG.has(last.tl) : false);
  if (titleBg || last.ft || BAR_OUTER.has(outer)) cls.push('jb-bar');
  if (titleBg) cls.push('jb-tlbox');
  // (the rounded inner theme, with the shadow every theme that loads it asks for, boxes a block
  // whether it has a background or not)
  if ((last.blk && BLOCK_BG.has(last.blk)) || (inner === 'rounded' && SHADOWED.has(theme))) cls.push('jb-blkbox');
  if (inner === 'rounded' && SHADOWED.has(theme)) cls.push('jb-shadow');
  if (BLOCK_TITLE_NORMAL.has(theme)) cls.push('jb-btnormal');
  return { theme, inner, outer, cls: cls.join(' ') };
}
// the type's size in pt (LaTeX's \normalsize) at each `fontsize`
const NORMALSIZE = { 8: 8, 9: 9, 10: 10, 11: 10.95, 12: 12, 14: 14.4, 17: 17.28, 20: 20.74 };

// ---------------------------------------------------------------- small helpers

const S0 = '\uE000';
const S1 = '\uE001';
const TOKEN = /\uE000([0-9a-z]+)\uE001/g;
const MAX_DEPTH = 24;

/** jimbeamer's reading of a flag: false, no, off, 0 and empty are not set; anything else is. */
export function asBool(value, dflt = false) {
  if (value === undefined || value === null) return dflt;
  if (Array.isArray(value)) return value.length > 0;
  return !['false', 'no', 'off', '0', ''].includes(String(value).trim().toLowerCase());
}

const scalar = (v) => (Array.isArray(v) ? v.join(', ') : v == null ? '' : String(v));

/** The class the metadata asks for: 'beamer' (a deck) unless it names another (a document). */
export function documentClass(meta) {
  return scalar(meta?.documentclass).trim() || 'beamer';
}

/**
 * `aspectratio` as beamer spells it ('169'), however it was written — 169, 16:9, '16/9',
 * 1.41:1, or 969, which is what YAML makes of an unquoted 16:9 (base 60) — or null for none
 * or one beamer does not have (jimbeamer leaves it out: beamer's 4:3).
 */
export function aspectRatio(value) {
  if (value == null || typeof value === 'boolean' || value === '') return null;
  const written = String(value).trim().toLowerCase().replace(/:1$/, '');
  const candidates = [written.replace(/[\s:/.x]/g, '')];
  if (/^\d+$/.test(written) && +written >= 60) candidates.push(`${Math.floor(+written / 60)}${+written % 60}`);
  return candidates.find((c) => Object.hasOwn(ASPECT, c)) ?? null;
}

/** babel's name for `lang:` (a tag, or babel's own name), or null. */
export function babelLanguage(value) {
  const tag = scalar(value).trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return null;
  for (const k of [tag, tag.split('-')[0]]) if (Object.hasOwn(BABEL, k)) return BABEL[k];
  return /^[a-z]{4,}$/.test(tag) ? tag : null;
}

/** `lang:` as an HTML lang attribute's tag (for hyphenation), or ''. */
function langTag(value) {
  const v = scalar(value).trim().replace(/_/g, '-');
  if (/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(v)) return v;
  const name = babelLanguage(v);
  return Object.keys(BABEL).find((k) => BABEL[k] === name) ?? '';
}

/**
 * The levels a highlight key names, each a list of macros, outermost first (jimbeamer's
 * highlight_levels): commas (or a list's items) separate levels, spaces nest macros within
 * one; `dflt`, read the same way, when it names none.
 * @returns {string[][]}
 */
export function highlightLevels(value, dflt = 'hlbl') {
  const items = Array.isArray(value) ? value : [value];
  const levels = items.filter((x) => x != null).flatMap((x) => String(x).split(','))
    .map((l) => l.trim().split(/\s+/).filter(Boolean)).filter((l) => l.length);
  return levels.length ? levels : highlightLevels(dflt, 'hlbl');
}

/**
 * Whether `@if` / `@ifnot` (`kind`) naming `variable` holds: set or not, read as a flag; each
 * '!' in front turns the question round. Naming nothing never holds.
 */
function holds(ctx, kind, variable) {
  let v = scalar(variable).trim();
  let want = kind === 'if';
  while (v.startsWith('!')) {
    v = v.slice(1).trimStart();
    want = !want;
  }
  v = v.split(/\s+/)[0];
  return v ? asBool(ctx.meta[v]) === want : false;
}

/**
 * What jimbeamer takes out of the text before anything reads it, and the footnotes: the lines
 * to skip — an HTML comment that opens a line, through its `-->` line (strip_comments), and
 * footnote definitions — and the definitions by label (`[^a]: text`, going on over indented
 * lines, further paragraphs indented, and lazy lines). Fenced code, verbatim environments and
 * `@preamble` blocks are content, as for jimbeamer's LiteralScanner.
 * Also the `@preamble` blocks' LaTeX, joined in order (jimbeamer's split_preamble).
 * @returns {{skip: Set<number>, notes: Map<string, {label: string, n: number, lines: {t: string, n: number}[]}>, preamble: string}}
 */
function scanSource(lines, start) {
  const skip = new Set();
  const notes = new Map();
  const preamble = [];
  let fence = '';
  let verb = '';
  let pre = false;
  let comment = false;
  let def = null;
  for (let i = start; i < lines.length; i++) {
    const t = lines[i];
    if (comment) {
      skip.add(i);
      comment = !t.includes('-->');
      continue;
    }
    if (pre) {
      if (PREAMBLE_END.test(t)) { pre = false; continue; }
      if (!/^ {0,3}#{1,6}(?:[ \t]|$)/.test(t)) { preamble.push(t); continue; }
      pre = false;
    }
    if (fence) {
      const c = t.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = '';
      continue;
    }
    if (verb) {
      if (new RegExp(`^[ \\t]*\\\\end\\{${verb.replace(/\*/g, '\\*')}\\}`).test(t)) verb = '';
      continue;
    }
    if (def) {
      if (!t.trim()) { def.blanks++; continue; }
      if (/^(?: {2,}|\t)/.test(t) || (!def.blanks && !/^\s*(?:[-*+>#@%]|\d{1,9}[.)]|`{3}|~{3}|\\begin|\\\[|\$\$|===|\[\^[^\]\s]+\]:)/.test(t))) {
        for (; def.blanks; def.blanks--) def.note.lines.push({ t: '', n: i });
        def.note.lines.push({ t: t.replace(/^(?: {1,4}|\t)/, ''), n: i });
        skip.add(i);
        continue;
      }
      def = null;
    }
    if (COMMENT.test(t)) continue;
    if (PREAMBLE.test(t)) { pre = true; preamble.push(''); continue; }
    if (HTML_COMMENT_OPEN.test(t)) {
      skip.add(i);
      comment = !t.slice(t.indexOf('<!--') + 4).includes('-->');
      continue;
    }
    const f = t.match(FENCE);
    if (f && !(f[2][0] === '`' && f[3].includes('`'))) { fence = f[2]; continue; }
    const b = t.match(BEGIN);
    if (b && VERBATIM_ENVS.has(b[2]) && t.indexOf(`\\end{${b[2]}}`, b[0].length) < 0) { verb = b[2]; continue; }
    const d = t.match(FOOT_DEF);
    if (d) {
      const key = d[1].toLowerCase();
      const note = { label: d[1], n: i, lines: [{ t: d[2], n: i }] };
      if (!notes.has(key)) notes.set(key, note);
      def = { note, blanks: 0 };
      skip.add(i);
    }
  }
  return { skip, notes, preamble: preamble.join('\n') };
}

// ---------------------------------------------------------------- metadata (YAML, the usual part)

/**
 * The deck's (or a slide's) metadata block as an object: `key: value` lines, with quoted
 * strings, flow lists `[a, b]`, block lists (`- a` lines) and block scalars (`|`, `>`). The
 * comments jimbeamer takes out first (`#`, `%` and `<!-- -->` lines) are skipped. Not a YAML
 * parser: enough for what decks write.
 * @returns {Record<string, string|string[]|null>}
 */
export function parseMeta(lines) {
  const out = {};
  let key = null;
  let block = null; // { key, fold, indent, lines }
  const unquote = (v) => {
    v = v.trim();
    if (v.startsWith("'") && v.endsWith("'") && v.length > 1) return v.slice(1, -1).replace(/''/g, "'");
    if (v.startsWith('"') && v.endsWith('"') && v.length > 1) {
      return v.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', '"': '"', '\\': '\\' })[c] ?? `\\${c}`);
    }
    return v.replace(/\s+#.*$/, '');
  };
  const value = (v) => {
    const t = v.trim();
    if (t.startsWith('[') && t.endsWith(']')) {
      return t.slice(1, -1).split(',').map((x) => unquote(x)).filter((x) => x !== '');
    }
    return unquote(t);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (block) {
      const ind = line.match(/^[ \t]*/)[0].length;
      if (!line.trim() || ind > 0) {
        if (block.indent === null && line.trim()) block.indent = ind;
        block.lines.push(line.slice(Math.min(ind, block.indent ?? 0)));
        continue;
      }
      out[block.key] = (block.fold ? block.lines.join(' ') : block.lines.join('\n')).replace(/\s+$/, '');
      block = null;
    }
    if (/^%/.test(line) || /^[ \t]*#/.test(line) || /^[ \t]*<!--.*-->[ \t]*$/.test(line) || !line.trim()) continue;
    const item = line.match(/^[ \t]+-[ \t]+(.*)$/) || line.match(/^-[ \t]+(.*)$/);
    if (item && key) {
      if (!Array.isArray(out[key])) out[key] = [];
      out[key].push(unquote(item[1]));
      continue;
    }
    const m = line.match(/^([A-Za-z_][-\w]*)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/);
    if (!m) {
      // a quoted value carried on to the next line
      if (key && typeof out[key] === 'string' && line.trim()) out[key] = `${out[key]} ${unquote(line)}`;
      continue;
    }
    key = m[1];
    let v = m[2] ?? '';
    if (/^[|>][-+]?[ \t]*(?:#.*)?$/.test(v.trim())) {
      block = { key, fold: v.trim()[0] === '>', indent: null, lines: [] };
      continue;
    }
    // a quoted string over several lines
    const q = v.trim()[0];
    if ((q === '"' || q === "'") && !(v.trim().length > 1 && v.trim().endsWith(q))) {
      while (i + 1 < lines.length && !lines[i + 1].trimEnd().endsWith(q)) v += ` ${lines[++i].trim()}`;
      if (i + 1 < lines.length) v += ` ${lines[++i].trim()}`;
    }
    out[key] = v.trim() === '' ? null : value(v);
  }
  if (block) out[block.key] = (block.fold ? block.lines.join(' ') : block.lines.join('\n')).replace(/\s+$/, '');
  return out;
}

/** The deck's metadata block, if it opens the text: its lines' end, and the object. */
function frontMatter(lines) {
  if (!/^---[ \t]*$/.test(lines[0] ?? '')) return null;
  for (let i = 1; i < lines.length; i++) {
    if (META_CLOSE.test(lines[i])) return { end: i + 1, meta: parseMeta(lines.slice(1, i)) };
  }
  return null; // not closed: not metadata at all, as for jimbeamer
}

/**
 * The headings of a jimbeamer deck or document, as jimbeamer reads them (the outline, Ctrl+P
 * then '#'): a deck's parts, sections and frame titles (a slide's own block's too), a
 * document's sections by their level; without attribute lists, never a heading in a comment,
 * a `@preamble` or a slide's block.
 * @returns {{text: string, level: number, line: number, slug: string}[]}
 */
export function jimbeamerOutline(source) {
  const lines = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const fm = frontMatter(lines);
  const meta = fm ? fm.meta : {};
  const start = fm ? fm.end : 0;
  const scan = scanSource(lines, start);
  const plain = (t) => String(t ?? '').replace(/\[\^[^\]\s]+\]/g, '').replace(/\s+/g, ' ').trim();
  const out = [];
  if (documentClass(meta) !== 'beamer') {
    const chapters = CHAPTER_CLASSES.has(documentClass(meta));
    let top = scalar(meta['top-level']).trim().replace(/^\\/, '');
    if (!DOC_LEVELS.includes(top)) top = chapters ? 'chapter' : 'section';
    for (const it of splitDocument(lines, start, scan.skip).items) {
      if (it.kind !== 'heading') continue;
      const h = documentHeading(it.text);
      const level = h.command ? DOC_LEVELS.indexOf(h.command) - DOC_LEVELS.indexOf(top) + 1 : it.level;
      out.push({ text: plain(h.title), level: Math.min(6, Math.max(1, level)), line: it.n, slug: h.label });
    }
    return out;
  }
  let base = 0;
  for (const s of splitDeck(lines, start, 1, scan.skip)) {
    if (s.kind === 'frame') {
      if (s.title) out.push({ text: plain(s.title), level: base + 1, line: s.n, slug: s.label || '' });
    } else {
      base = s.kind === 'subsection' ? 2 : 1;
      out.push({ text: plain(s.title), level: base, line: s.n, slug: '' });
    }
  }
  return out;
}

/**
 * The labels a deck's frames carry (`# Title {#label}`, `label:` in a slide's block), which
 * `[text](#label)` links to.
 */
export function deckLabels(text) {
  const out = new Set();
  for (const line of String(text).split('\n')) {
    const h = line.match(ATX);
    if (h && h[2]) {
      const a = h[2].match(HEADING_ATTRS);
      if (a) for (const t of a[1].split(/\s+/)) if (t.startsWith('#') && t.length > 1) out.add(t.slice(1));
    }
    const l = line.match(/^label[ \t]*:[ \t]*['"]?([-\w:.]+)/);
    if (l) out.add(l[1]);
  }
  return out;
}

// ---------------------------------------------------------------- the deck's structure

/**
 * The deck's slides, in order: { kind: 'frame' | 'part' | 'section' | 'subsection', n (its
 * first line), title (source text, or null), options, label, meta (a slide's block), lines
 * ({t, n}: the body) }.
 */
function splitDeck(lines, start, slideLevel, skip) {
  const slides = [];
  let cur = null;
  let fence = '';
  let verb = '';
  let env = '';
  let pre = false;
  let stack = [];
  let prevText = false;
  let breakAt = -1;

  const begin = (props) => {
    cur = { kind: 'frame', title: null, options: [], label: '', meta: null, lines: [], ...props };
    slides.push(cur);
    breakAt = -1;
  };
  const add = (t, n) => {
    if (!cur) {
      if (!t.trim()) return;
      begin({ n: breakAt >= 0 ? breakAt : n });
    }
    cur.lines.push({ t, n });
  };

  for (let i = start; i < lines.length; i++) {
    const t = lines[i];
    if (pre) {
      if (PREAMBLE_END.test(t)) { pre = false; continue; }
      if (!/^ {0,3}#{1,6}(?:[ \t]|$)/.test(t)) continue;
      pre = false;
    }
    if (fence) {
      add(t, i);
      const c = t.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = '';
      continue;
    }
    if (verb) {
      add(t, i);
      if (new RegExp(`^[ \\t]*\\\\end\\{${verb.replace(/\*/g, '\\*')}\\}`).test(t)) verb = '';
      continue;
    }
    if (COMMENT.test(t) || skip.has(i)) continue; // taken out before anything reads the deck
    if (PREAMBLE.test(t)) { pre = true; continue; }
    const f = t.match(FENCE);
    if (f && !(f[2][0] === '`' && f[3].includes('`'))) {
      fence = f[2];
      add(t, i);
      prevText = false;
      continue;
    }
    const h = t.match(ATX);
    if (h) {
      const level = h[1].length;
      if (level <= slideLevel) {
        stack = [];
        env = '';
        const { title, options, label, sectioning } = headingAttributes(h[2] || '');
        if (sectioning || level < slideLevel) {
          slides.push({ kind: sectioning || 'section', n: i, title });
          cur = null;
          breakAt = -1;
        } else {
          begin({ n: i, title: title || null, options, label });
        }
        prevText = false;
        continue;
      }
      add(t, i);
      prevText = false;
      continue;
    }
    if (env) {
      add(t, i);
      if (new RegExp(`^[ \\t]*\\\\end\\{${env.replace(/\*/g, '\\*')}\\}`).test(t)) env = '';
      continue;
    }
    const b = t.match(BEGIN);
    if (b && t.indexOf(`\\end{${b[2]}}`, b[0].length) < 0) {
      if (VERBATIM_ENVS.has(b[2])) verb = b[2]; else env = b[2];
      add(t, i);
      prevText = false;
      continue;
    }
    if (!stack.length) {
      if (META_OPEN.test(t) && !prevText) {
        // a slide's own block: unbroken lines up to --- (or ...), naming a key it knows
        let j = i + 1;
        while (j < lines.length && lines[j].trim() && !META_CLOSE.test(lines[j]) && !FENCE.test(lines[j])) j++;
        if (j > i + 1 && j < lines.length && META_CLOSE.test(lines[j])) {
          const meta = parseMeta(lines.slice(i + 1, j));
          if (Object.keys(meta).some((k) => SLIDE_KEYS.has(k))) {
            for (const k of SECTIONING) {
              if (meta[k] != null) slides.push({ kind: k, n: i, title: scalar(meta[k]) });
            }
            const opts = meta.options == null ? [] : Array.isArray(meta.options) ? meta.options : [meta.options];
            begin({ n: i, title: meta.title == null ? null : scalar(meta.title), options: opts.map((o) => String(o).replace(/^\[|\]$/g, '')), label: scalar(meta.label), meta });
            i = j;
            prevText = false;
            continue;
          }
        }
      }
      if (/^ {0,3}=+[ \t]*$/.test(t) && prevText && cur) {
        // a setext heading (level 1): the paragraph above is a frame's title
        let k = cur.lines.length;
        while (k > 0 && cur.lines[k - 1].t.trim()) k--;
        const para = cur.lines.splice(k);
        if (cur.title == null && !cur.lines.some((l) => l.t.trim())) slides.splice(slides.indexOf(cur), 1);
        const { title, options, label, sectioning } = headingAttributes(para.map((l) => l.t.trim()).join(' '));
        if (sectioning) {
          slides.push({ kind: sectioning, n: para[0].n, title });
          cur = null;
        } else begin({ n: para[0].n, title: title || null, options, label });
        prevText = false;
        continue;
      }
    }
    // a break starts a slide, closing what is open (but in a list item it is a rule there)
    if (HR.test(t) && !prevText && (!stack.length || !/^[ \t]/.test(t))) {
      stack = [];
      cur = null;
      breakAt = i;
      continue;
    }
    let d;
    if ((d = t.match(DIRECTIVE_END))) {
      const at = d[1] ? stack.lastIndexOf(d[1]) : stack.length - 1;
      if (at >= 0) stack = stack.slice(0, at);
    } else if (!ELSE.test(t) && (d = t.match(DIRECTIVE))) {
      if (d[1] === 'column' && stack.includes('column')) stack = stack.slice(0, stack.lastIndexOf('column'));
      stack.push(d[1]);
    }
    add(t, i);
    prevText = !!t.trim() && !/^[ \t]/.test(t) && !/^([-*+]|\d{1,9}[.)])([ \t]|$)/.test(t) && !d && !MACRO_LINE.test(t);
  }
  return slides;
}

/** A heading's text and the attributes jimbeamer reads off its end. */
function headingAttributes(text) {
  const m = text.match(HEADING_ATTRS);
  const out = { title: text.trim(), options: [], label: '', sectioning: '' };
  if (!m) return out;
  out.title = text.slice(0, m.index).trim();
  for (const tok of m[1].trim().split(/\s+/)) {
    if (tok.startsWith('.') && SECTIONING.includes(tok.slice(1))) out.sectioning = tok.slice(1);
    else if (tok.startsWith('.') && FRAME_OPTIONS.has(tok.slice(1))) out.options.push(tok.slice(1));
    else if (tok.startsWith('#')) out.label = tok.slice(1);
    else if (tok.includes('=')) {
      const [k, v] = tok.split(/=(.*)/);
      if (k === 'label') out.label = v;
      else out.options.push(tok);
    }
  }
  return out;
}

/**
 * A frame's body as a tree: { children: [ {md: line, n, code} | {raw: env, text, n, indent} |
 * {math: tex, n, indent} | {macro: text, n, indent} | {dir: name, args, n, children, elseAt} ] }.
 */
function bodyTree(lines) {
  const root = { dir: '', children: [] };
  let stack = [root];
  let fence = '';
  let unclosed = 0;
  for (let k = 0; k < lines.length; k++) {
    const { t, n } = lines[k];
    const top = stack[stack.length - 1];
    const indent = t.match(/^[ \t]*/)[0];
    if (fence) {
      top.children.push({ md: t, n, code: true });
      const c = t.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = '';
      continue;
    }
    const f = t.match(FENCE);
    if (f && !(f[2][0] === '`' && f[3].includes('`'))) {
      fence = f[2];
      top.children.push({ md: t, n, code: true });
      continue;
    }
    const b = t.match(BEGIN);
    if (b) {
      // a raw LaTeX environment, up to its \end (environments of the same name may nest)
      const name = b[2];
      const open = `\\begin{${name}}`;
      const close = `\\end{${name}}`;
      let depth = 0;
      let j = k;
      for (; j < lines.length; j++) {
        const l = lines[j].t;
        for (let p = l.indexOf(open); p >= 0; p = l.indexOf(open, p + 1)) depth++;
        for (let p = l.indexOf(close); p >= 0; p = l.indexOf(close, p + 1)) depth--;
        if (depth <= 0) break;
      }
      const end = Math.min(j, lines.length - 1);
      top.children.push({ raw: name, text: lines.slice(k, end + 1).map((l) => l.t).join('\n').trim(), n, indent });
      k = end;
      continue;
    }
    if (/^\s*\\\[/.test(t)) {
      if (/\\\][ \t]*$/.test(t) && t.trim().length > 4) {
        top.children.push({ math: t.trim().slice(2, -2), n, indent });
        continue;
      }
      if (/^\s*\\\[[ \t]*$/.test(t) && k >= unclosed) {
        let j = k + 1;
        while (j < lines.length && lines[j].t.trim() && !/\\\][ \t]*$/.test(lines[j].t)) j++;
        // (an opener below this one, before line j, would find no closer either)
        if (!(j < lines.length && lines[j].t.trim())) unclosed = j;
        if (j < lines.length && lines[j].t.trim()) {
          const tex = lines.slice(k + 1, j + 1).map((l) => l.t).join('\n').replace(/\\\][ \t]*$/, '');
          top.children.push({ math: tex, n, indent });
          k = j;
          continue;
        }
      }
    }
    if (/^\s*\$\$/.test(t)) {
      // $$ … $$ starting a line, perhaps over several lines (within one paragraph)
      const rest = t.trim().slice(2);
      const e = rest.indexOf('$$');
      if (e >= 0 && !rest.slice(e + 2).trim()) {
        top.children.push({ math: rest.slice(0, e), n, indent });
        continue;
      }
      if (e < 0) {
        let j = k + 1;
        while (j < lines.length && lines[j].t.trim() && lines[j].t.indexOf('$$') < 0) j++;
        if (j < lines.length && lines[j].t.trim() && !lines[j].t.slice(lines[j].t.indexOf('$$') + 2).trim()) {
          const tex = [rest, ...lines.slice(k + 1, j + 1).map((l) => l.t)].join('\n');
          top.children.push({ math: tex.slice(0, tex.lastIndexOf('$$')), n, indent });
          k = j;
          continue;
        }
      }
    }
    let d;
    if ((d = t.match(DIRECTIVE_END))) {
      if (d[1]) {
        let at = -1;
        for (let s = stack.length - 1; s > 0; s--) if (stack[s].dir === d[1]) { at = s; break; }
        if (at > 0) stack = stack.slice(0, at);
      } else if (stack.length > 1) stack.pop();
      continue;
    }
    if (ELSE.test(t)) {
      let at = -1;
      for (let s = stack.length - 1; s > 0; s--) if (stack[s].dir === 'if' || stack[s].dir === 'ifnot') { at = s; break; }
      if (at > 0) {
        stack = stack.slice(0, at + 1);
        stack[at].elseAt = stack[at].children.length;
      }
      continue;
    }
    if ((d = t.match(DIRECTIVE)) && stack.length < MAX_DEPTH) {
      if (d[1] === 'column') {
        let at = -1;
        for (let s = stack.length - 1; s > 0; s--) if (stack[s].dir === 'column') { at = s; break; }
        if (at > 0) stack = stack.slice(0, at);
      }
      const node = { dir: d[1], args: d[2], n, children: [], elseAt: -1 };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
      continue;
    }
    if (DEFINITION_LINE.test(t)) {
      // definitions (\newcommand …), perhaps over a few lines, while a brace is open
      const j = definitionLines(lines, k);
      if (j >= k) {
        top.children.push({ macro: lines.slice(k, j + 1).map((l) => l.t).join('\n').trim(), n, indent, def: true });
        k = j;
        continue;
      }
    }
    if (MACRO_LINE.test(t)) {
      top.children.push({ macro: t.trim(), n, indent });
      continue;
    }
    top.children.push({ md: t, n, code: false });
  }
  return root;
}

// ---------------------------------------------------------------- rendering

/**
 * The deck as HTML: a column of slides (see the top of this file); a document (`documentclass:`
 * anything but beamer) as one page instead (renderDocument).
 * @param {string} source the deck
 * @param {{resolveLink?: (url: string) => string,
 *          resolveImage?: (url: string) => {src: string, path?: string},
 *          slideLevel?: number}} [opts]
 * @param {import('./markdown.js').BlockCache} [cache] the frames rendered last time, taken
 *   from it where they are the same (see "rendering again, in part", below; not for a
 *   document, nor with functions in `opts`)
 * @returns {string}
 */
export function renderDeck(source, opts = {}, cache = null) {
  let lines = String(source).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\uE000-\uE005\u0000]/g, '').split('\n');
  const fm = frontMatter(lines);
  const meta = fm ? fm.meta : {};
  const start = fm ? fm.end : 0;
  const scan = scanSource(lines, start);
  if (documentClass(meta) !== 'beamer') return renderDocument(lines, start, meta, scan, opts);
  const slideLevel = opts.slideLevel || 1;
  const ratio = aspectRatio(meta.aspectratio) || '43';
  const [w, h] = ASPECT[ratio];
  const pt = fontSize(meta);
  const look = themeLook(meta);
  const { outer } = look;
  // the text area: the slide less its margins (and, upright, a frame title and footline)
  const margin = outer === 'infolines' ? (NORMALSIZE[pt] || 10.95) * 0.3515 : 10;
  const ctx = makeContext(meta, opts, scan, {
    width: w, paperW: w, paperH: h, textW: 100 * (w - 2 * margin) / w, textH: 100 * (h - 26) / w, basePt: NORMALSIZE[pt] || 10.95,
  });
  const slides = splitDeck(lines, start, slideLevel, scan.skip);
  lines = null;
  if (cache) cacheFrames(ctx, cache, [opts, slideLevel, meta, scan.preamble, [...scan.notes]]);

  const parts = [];
  let num = 0;
  const shortTitle = metaInline(meta['short-title'] ?? meta.title, ctx);
  const shortAuthor = metaInline(meta['short-author'] ?? meta.author, ctx);
  const shortDate = metaInline(meta['short-date'] ?? meta.date, ctx);
  const shortInst = metaInline(meta['short-institute'] ?? meta.institute, ctx);
  // (TOTAL: the number of slides, once it is known)
  const TOTAL = '\uE005';
  const footline = outer === 'infolines'
    ? (k) => `<div class="jb-footline jb-infolines"><span>${shortAuthor}${shortInst ? `<span class="jb-inst">(${shortInst})</span>` : ''}</span><span>${shortTitle}</span><span>${shortDate}<span class="jb-num">${k} / ${TOTAL}</span></span></div>`
    : outer === 'split' || outer === 'shadow'
      ? () => `<div class="jb-footline jb-split"><span>${shortAuthor}</span><span>${shortTitle}</span></div>`
      // (Berlin's: author and institute, then the title; no number, as beamer's default has none)
      : look.theme === 'berlin'
        ? () => `<div class="jb-footline jb-miniframes"><span><span>${shortAuthor}</span><span>${shortInst}</span></span><span><span>${shortTitle}</span></span></div>`
        : (k) => `<div class="jb-footline"><span class="jb-num">${k}</span></div>`;
  // The headline. The split themes': every section's name, the current one's brighter, and the
  // current section's subsections. The miniframes and smoothbars themes': every section's
  // name over a dot for each of its frames (its section page's too), the current one's filled,
  // and (unless the theme says not to) a bar below with the current subsection's.
  const sections = slides.filter((s) => s.kind === 'section');
  const perSection = new Map(sections.map((s) => [s, 0]));
  const sectionPages = asBool(meta['section-titles'], true);
  {
    let cur = null;
    for (const s of slides) {
      if (s.kind === 'section') cur = s;
      if (cur && (s.kind === 'frame' || (sectionPages && s.kind !== 'part'))) perSection.set(cur, perSection.get(cur) + 1);
    }
  }
  let curSection = null;
  let subsections = [];
  let inSection = 0;
  const subBar = !['singapore', 'frankfurt'].includes(look.theme);
  const headline = outer === 'split' || outer === 'shadow'
    ? () => `<div class="jb-headline"><span>${sections.map((s) => `<span${s === curSection ? ' class="jb-current"' : ''}>${titleMd(s.title, ctx)}</span>`).join('')}</span>`
      + `<span>${subsections.map((s, i) => `<span${i === subsections.length - 1 ? ' class="jb-current"' : ''}>${titleMd(s.title, ctx)}</span>`).join('')}</span></div>`
    : outer === 'miniframes' || outer === 'smoothbars'
      ? () => `<div class="jb-headline jb-navigation"><div class="jb-nav">${sections.map((s) => `<span${s === curSection ? ' class="jb-current"' : ''}><span>${titleMd(s.title, ctx)}</span>`
        + `<span class="jb-dots">${Array.from({ length: perSection.get(s) }, (_, i) => `<i${s === curSection && i === inSection - 1 ? ' class="jb-on"' : ''}></i>`).join('')}</span></span>`).join('')}</div>`
        + `${subBar ? `<div class="jb-subbar">${subsections.length ? titleMd(subsections[subsections.length - 1].title, ctx) : ''}</div>` : ''}</div>`
      // (infolines': the current section | subsection; Madrid and Boadilla have none)
      : outer === 'infolines' && look.theme !== 'madrid' && look.theme !== 'boadilla'
        ? () => `<div class="jb-headline jb-infolines"><span>${curSection ? titleMd(curSection.title, ctx) : ''}</span><span>${subsections.length ? titleMd(subsections[subsections.length - 1].title, ctx) : ''}</span></div>`
        : () => '';

  if (asBool(meta.titlepage, !!meta.title)) {
    num++;
    const authors = Array.isArray(meta.author) ? meta.author : meta.author == null ? [] : [meta.author];
    const insts = Array.isArray(meta.institute) ? meta.institute : meta.institute == null ? [] : [meta.institute];
    const row = (cls, html) => (html ? `<div class="${cls}">${html}</div>` : '');
    parts.push(`<section class="jb-frame jb-titlepage" data-line="0">${headline()}<div class="jb-framebody">`
      + `<div class="jb-titlebox">${row('jb-title', metaInline(meta.title, ctx))}${row('jb-subtitle', metaInline(meta.subtitle, ctx))}</div>`
      + row('jb-author', authors.map((a) => `<span>${metaInline(a, ctx)}</span>`).join(''))
      + row('jb-institute', insts.map((a) => `<span>${metaInline(a, ctx)}</span>`).join(''))
      + row('jb-date', metaInline(meta.date, ctx))
      + `</div>${footline(num)}</section>`);
  }
  if (asBool(meta.toc)) {
    num++;
    const items = [];
    for (const s of slides) {
      if (s.kind === 'section') items.push(`<li>${titleMd(s.title, ctx)}</li>`);
      else if (s.kind === 'subsection') items.push(`<li class="jb-sub">${titleMd(s.title, ctx)}</li>`);
    }
    parts.push(`<section class="jb-frame" data-line="0">${headline()}<div class="jb-frametitle">${inlineMd(scalar(meta['toc-title']) || 'Outline', ctx)}</div>`
      + `<div class="jb-framebody"><ol class="jb-toc">${items.join('')}</ol></div>${footline(num)}</section>`);
  }
  let partNo = 0;
  for (const s of slides) {
    if (s.kind !== 'frame') {
      if (s.kind === 'part') partNo++;
      if (s.kind === 'section') { curSection = s; subsections = []; inSection = 0; }
      if (s.kind === 'subsection') subsections.push(s);
      if (curSection && sectionPages && s.kind !== 'part') inSection++;
      const label = s.kind === 'part' ? `<div class="jb-partname">${escapeHtml(ctx.words.part)} ${roman(partNo).toUpperCase()}</div>` : '';
      if (!sectionPages) {
        parts.push(`<div class="jb-sectionmark" data-line="${s.n}">${escapeHtml(s.kind)}: ${titleMd(s.title, ctx)}</div>`);
        continue;
      }
      // (as jimbeamer hooks it on: \frame[plain,noframenumbering]{\sectionpage}, no headline,
      // footline or number)
      parts.push(`<section class="jb-frame jb-sectionpage jb-plain${s.kind === 'section' ? '' : ` jb-${s.kind}page`}" data-line="${s.n}"><div class="jb-framebody">`
        + `${label}<div class="jb-sectiontitle">${titleMd(s.title, ctx)}</div></div></section>`);
      continue;
    }
    if (curSection) inSection++;
    parts.push(renderFrame(s, ctx, () => ++num, footline, headline));
  }
  const minted = /^minted$/i.test(scalar(meta.highlighter).trim()) ? ' jb-minted' : '';
  const cls = `jb-deck jb-ar-${ratio} jb-fs-${FONT_SIZES.has(pt) ? pt : 11} ${look.cls}${minted}`;
  // beamer sets a formula's letters in the text's sans serif, slanted: a single Latin letter
  // (which MathML would turn into a maths italic) marked so that app.css can; upright to
  // MathML (Safari maps a bare one to the maths italic character, which the text's font has
  // not, whatever the CSS says), slanted by app.css
  if (ctx.frames) ctx.frames.cache.end();
  const html = parts.join('\n').replace(/<mi>([A-Za-z])<\/mi>/g, '<mi class="jb-v" mathvariant="normal">$1</mi>').replaceAll(TOTAL, num);
  return `<div class="${cls}"${langAttr(meta)} data-jb-ratio="${(w / h).toFixed(4)}">\n${html}\n</div>`;
}

/** The type's size in pt that `fontsize` or `classoption` asks for (NaN: none). */
function fontSize(meta) {
  const opt = `${scalar(meta.classoption)} ${scalar(meta.fontsize)}`;
  return Number((opt.match(/(\d+)pt/) || [])[1]);
}

const langAttr = (meta) => {
  const tag = langTag(meta.lang);
  return tag ? ` lang="${escapeHtml(tag)}"` : '';
};

/** What rendering a deck or a document carries along: its metadata, tokens, counters. */
function makeContext(meta, opts, scan, more) {
  return {
    opts, meta, tokens: [], depth: 0, doc: false,
    highlights: {
      '': highlightLevels(meta.highlight, 'hlbl, hlbl textbf'),
      '+': highlightLevels(meta['highlight-plus'], 'hlgr, hlgr textbf'),
      '-': highlightLevels(meta['highlight-minus'], 'hlrd, hlrd textbf'),
    },
    smart: asBool(meta.smart, true),
    words: WORDS[babelLanguage(meta.lang)] || WORDS.english,
    // footnotes: the definitions; those referenced so far, by label, and in order (a slide's,
    // or the document's); how many were set; whether a heading or a note is being rendered
    notes: scan.notes, noteNums: new Map(), noteList: [], noteCount: 0, noteSeq: 0, inTitle: 0, inNote: 0, inToc: false,
    figures: 0, theorems: 0, equations: 0,
    // a document: what only a slide means, as jimbeamer names it; inside how many directives
    // (an @if aside), and in how many @if branches not taken (which jimbeamer never looks at)
    slideOnly: [], dirDepth: 0, notTaken: 0,
    // the deck's own macros (\newcommand …: the preamble's, then the body's, as they come), and
    // those of them made with \gdef (which outlive a frame); whether `#` may be written as it
    // is (not in a frame that is not fragile: its body was a macro's argument first)
    macros: preambleMacros(meta, scan), macroGlobals: new Map(), fragile: true,
    ...more,
  };
}

/** The macros `header-includes` and the `@preamble` blocks define, in that order. */
function preambleMacros(meta, scan) {
  const macros = new Map();
  const hi = meta['header-includes'];
  const text = [...(Array.isArray(hi) ? hi : hi == null ? [] : [hi]).map(String), scan.preamble].join('\n');
  expandMacros(text, macros, { collect: true, strict: true });
  return macros;
}

/**
 * `f()` in a group of LaTeX's (a frame, an environment): the macros it defines are gone after
 * it, but for those made global (\gdef).
 */
function scoped(ctx, f) {
  const scope = openScope(ctx);
  try {
    return f();
  } finally {
    closeScope(ctx, scope);
  }
}

function openScope(ctx) {
  const scope = [ctx.macros, ctx.macroGlobals];
  ctx.macros = new Map(ctx.macros);
  ctx.macroGlobals = new Map();
  return scope;
}

function closeScope(ctx, [outer, outerGlobals]) {
  const globals = ctx.macroGlobals;
  ctx.macros = outer;
  ctx.macroGlobals = outerGlobals;
  for (const [k, v] of globals) { outer.set(k, v); outerGlobals.set(k, v); }
}

/** A heading's text (a frame's title, a section's) as inline HTML: no footnote can go there. */
function titleMd(text, ctx) {
  ctx.inTitle++;
  try {
    return inlineMd(text, ctx);
  } finally {
    ctx.inTitle--;
  }
}

function renderFrame(s, ctx, next, footline, headline = () => '') {
  const m = s.meta || {};
  let keep = true;
  let why = '';
  if (m.if != null && !holds(ctx, 'if', m.if)) { keep = false; why = `if: ${scalar(m.if)}`; }
  if (m.ifnot != null && !holds(ctx, 'ifnot', m.ifnot)) { keep = false; why = `ifnot: ${scalar(m.ifnot)}`; }
  const opts = new Set(s.options.map((o) => String(o).trim()));
  const plain = opts.has('plain');
  const align = opts.has('t') ? ' jb-t' : opts.has('b') ? ' jb-b' : '';
  const id = s.label ? ` id="${escapeHtml(ID_PREFIX + s.label)}"` : '';
  const k = keep ? next() : 0;
  const tag = keep ? '' : `<div class="jb-tag jb-excluded-tag">not in this build (${escapeHtml(why)})</div>`;
  // a footnote is set again on a later slide; a slide left out sets none
  ctx.noteNums = new Map();
  const count = ctx.noteCount;
  // a frame is a group: what it defines is its own (and in one that is not fragile, its body
  // was beamer's argument before LaTeX read it: a definition's # is to be written ##)
  const [title, body, notes] = cachedFrame(s, ctx, () => {
    const [t, b] = scoped(ctx, () => {
      ctx.fragile = opts.has('fragile');
      try {
        return [s.title != null && s.title !== '' ? `<div class="jb-frametitle">${titleMd(s.title, ctx)}</div>` : '',
          renderFlow(bodyTree(s.lines).children, ctx)];
      } finally {
        ctx.fragile = true;
      }
    });
    return [t, b, footnotes(ctx, 'div')];
  });
  if (!keep) ctx.noteCount = count;
  return `<section class="jb-frame${plain ? ' jb-plain' : ''}${align}${keep ? '' : ' jb-excluded'}" data-line="${s.n}"${id}>`
    + `${tag}${plain ? '' : headline()}${title}<div class="jb-framebody">${body}</div>${notes}${plain || !keep ? '' : footline(k)}</section>`;
}

// ---------------------------------------------------------------- rendering again, in part
//
// A frame's title, body and footnotes are most of a deck's rendering, and typing changes one
// frame at a time (#132). So, given a BlockCache, a frame rendered last time is taken from it.
// What a frame's HTML depends on: its lines; the deck's metadata, preamble and footnote
// definitions (the same for every frame: the cache starts afresh when they change); and what
// the frames before it left in the context, which is of two kinds: the counters and such
// (smallState: footnote numbers, theorem and equation numbers, …, taken whole) and the macros
// (\newcommand: \gdef in a frame, a definition in a title), which may be many, and are named
// by what was defined since (as markdown.js names the state between sections). A hit puts the
// context as the frame left it last time, and defines what it defined.

/** The context's parts that are the deck's, or kept apart (`macros`, `macroGlobals`): not in smallState. */
const NOT_SMALL = new Set(['tokens', 'opts', 'meta', 'notes', 'highlights', 'words', 'frames', 'macros', 'macroGlobals']);
const MAP = '\u0000map';
const TOKENS = '\u0000tokens';

/**
 * The rest of the context, as JSON (Maps as `{"\0map": entries}`); throws for a function. Of
 * the tokens, how many there are: a heading's id is made of its text with their placeholders
 * in it (their numbers), and so depends on it.
 */
function smallState(ctx) {
  const o = { [TOKENS]: ctx.tokens.length };
  for (const k of Object.keys(ctx).sort()) if (!NOT_SMALL.has(k)) o[k] = ctx[k];
  return JSON.stringify(o, (k, v) => {
    if (typeof v === 'function' || v instanceof Set) throw new TypeError(`cannot keep ${k}`);
    return v instanceof Map ? { [MAP]: [...v] } : v;
  });
}

const fromSmall = (json) => JSON.parse(json, (k, v) => (v && typeof v === 'object' && MAP in v ? new Map(v[MAP]) : v));

/** Frames are taken from `cache` for the deck that `shared` (its metadata …) describes, if it can be told. */
function cacheFrames(ctx, cache, shared) {
  let doc;
  try {
    doc = JSON.stringify(shared, noFunctions);
  } catch {
    return;
  }
  cache.begin(doc);
  ctx.macros = new LogMap(ctx.macros);
  ctx.macroGlobals = new LogMap(ctx.macroGlobals);
  ctx.macros.log = [];
  ctx.macroGlobals.log = [];
  ctx.frames = { cache, state: cache.id(0, '') };
}

/** `render()` ([title, body, notes] of frame `s`), or what it gave last time in the same state. */
function cachedFrame(s, ctx, render) {
  const fc = ctx.frames;
  const { macros, macroGlobals } = ctx;
  if (!fc || !(macros instanceof LogMap) || !(macroGlobals instanceof LogMap) || macros.bad || macroGlobals.bad) return render();
  let key;
  try {
    // the state: the one before the last frame, what that frame and what came after it
    // defined, and the rest of the context as it is now
    const change = `${smallState(ctx)}\n${JSON.stringify([macros.log, macroGlobals.log], noFunctions)}`;
    fc.state = fc.cache.id(fc.state, change);
    macros.log = [];
    macroGlobals.log = [];
    key = `${fc.state}\n${JSON.stringify([s.title, s.options, s.label, s.meta, s.lines.map((l) => [l.t, l.n - s.n])], noFunctions)}`;
  } catch {
    ctx.frames = null; // (from here on, everything is rendered)
    return render();
  }
  const e = fc.cache.get(key);
  if (e) {
    const { [TOKENS]: tokens, ...after } = fromSmall(e.after);
    Object.assign(ctx, after);
    // (the frame's tokens are its own: only how many there were counts after it)
    while (ctx.tokens.length < tokens) ctx.tokens.push({ html: '', plain: '' });
    for (const [k, v] of e.macros) macros.set(k, v);
    for (const [k, v] of e.globals) macroGlobals.set(k, v);
    // (kept as last rendered, at line e.at: moved only if the frame moved)
    if (e.at !== s.n) {
      e.out = e.out.map((h) => shiftLines(h, s.n - e.at));
      e.at = s.n;
    }
    return e.out;
  }
  const out = render();
  try {
    if (ctx.macros !== macros || ctx.macroGlobals !== macroGlobals) throw new Error('replaced');
    fc.cache.set(key, {
      out, at: s.n, after: smallState(ctx), macros: [...macros.log], globals: [...macroGlobals.log],
    });
  } catch {
    ctx.frames = null;
  }
  return out;
}

/**
 * A footnote reference, `[^label]`: its number, linking to the note (set at the foot of the
 * slide, or the end of the document); a second one on the slide (in the document) is the
 * first one's mark. One with no definition, or in a heading, is marked as jimbeamer reports it.
 */
function footnoteRef(label, ctx) {
  const key = label.toLowerCase();
  const note = ctx.notes.get(key);
  const shown = escapeHtml(`[^${label}]`);
  if (!note) return `<span class="jb-error" title="footnote [^${escapeHtml(label)}] has no definition: LaTeX will read its ^ as maths">${shown}</span>`;
  if (ctx.inTitle && ctx.inToc) return '';
  if (ctx.inTitle) return `<span class="jb-error jb-leftout" title="left out: jimbeamer sets no footnote in a heading (its note is set at the next reference)">${shown}</span>`;
  let ref = ctx.noteNums.get(key);
  if (!ref) {
    ref = { num: ++ctx.noteCount, id: `${ID_PREFIX}jbfn-${++ctx.noteSeq}`, note };
    ctx.noteNums.set(key, ref);
    ctx.noteList.push(ref);
  }
  return `<sup class="jb-fnref"><a href="#${ref.id}">${ref.num}</a></sup>`;
}

/** The notes referenced since the last call, set (no data-line: they are not in source order). */
function footnotes(ctx, tagName) {
  const list = ctx.noteList;
  ctx.noteList = [];
  if (!list.length) return '';
  ctx.inNote++;
  try {
    const items = list.map(({ num, id, note }) => {
      let body = renderFlow(bodyTree(note.lines).children, ctx).replace(/ data-line="\d+"/g, '').trim();
      // one paragraph: run on after the number
      if ((body.match(/<p>/g) || []).length === 1 && /^<p>[\s\S]*<\/p>$/.test(body)) body = body.slice(3, -4);
      return `<div class="jb-fn" id="${escapeHtml(id)}"><sup class="jb-fnmark">${num}</sup> ${body}</div>`;
    });
    return `<${tagName} class="jb-footnotes">${items.join('')}</${tagName}>`;
  } finally {
    ctx.inNote--;
  }
}

// ---------------------------------------------------------------- documents

/**
 * A document's parts, in order: { kind: 'heading', n, level, text } (any heading: ATX, or
 * setext over === or ---), { kind: 'lines', lines: [{t, n}] } (what is between them), and
 * { kind: 'error', n, text } where jimbeamer refuses something (a '===' slide block, a second
 * '@abstract'); and the abstract, `@abstract` … `@end`, lifted out wherever it stands.
 */
function splitDocument(lines, start, skip) {
  const items = [];
  let abstract = null;
  let run = null;
  let fence = '';
  let verb = '';
  let env = '';
  let pre = false;
  let abs = null;
  let stack = [];
  let prevText = false;
  const add = (t, n) => {
    if (!run) {
      run = { kind: 'lines', lines: [] };
      items.push(run);
    }
    run.lines.push({ t, n });
  };
  const heading = (n, level, text) => {
    items.push({ kind: 'heading', n, level, text });
    run = null;
    stack = [];
    env = '';
    prevText = false;
  };
  const endAbstract = () => {
    if (!abstract) abstract = abs;
    else items.push({ kind: 'error', n: abs.n, text: "a document has one '@abstract': jimbeamer leaves this one out" });
    abs = null;
  };

  for (let i = start; i < lines.length; i++) {
    const t = lines[i];
    if (abs) {
      // Markdown, so a fence in it is a fence (and its '@end' no closer)
      if (abs.fence) {
        abs.lines.push({ t, n: i });
        const c = t.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
        if (c && c[1][0] === abs.fence[0] && c[1].length >= abs.fence.length) abs.fence = '';
        continue;
      }
      const e = t.match(DIRECTIVE_END);
      if (e && (!e[1] || e[1] === 'abstract')) { endAbstract(); continue; }
      if (!/^ {0,3}#{1,6}(?:[ \t]|$)/.test(t)) {
        const f = t.match(FENCE);
        if (f && !(f[2][0] === '`' && f[3].includes('`'))) abs.fence = f[2];
        if (!skip.has(i) && !COMMENT.test(t)) abs.lines.push({ t, n: i });
        continue;
      }
      endAbstract(); // never closed: a heading ends it
    }
    if (pre) {
      if (PREAMBLE_END.test(t)) { pre = false; continue; }
      if (!/^ {0,3}#{1,6}(?:[ \t]|$)/.test(t)) continue;
      pre = false;
    }
    if (fence) {
      add(t, i);
      const c = t.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
      if (c && c[1][0] === fence[0] && c[1].length >= fence.length) fence = '';
      continue;
    }
    if (verb) {
      add(t, i);
      if (new RegExp(`^[ \\t]*\\\\end\\{${verb.replace(/\*/g, '\\*')}\\}`).test(t)) verb = '';
      continue;
    }
    if (COMMENT.test(t) || skip.has(i)) continue;
    if (PREAMBLE.test(t)) { pre = true; continue; }
    if (ABSTRACT_OPEN.test(t)) {
      abs = { n: i, lines: [], fence: '' };
      continue;
    }
    const f = t.match(FENCE);
    if (f && !(f[2][0] === '`' && f[3].includes('`'))) {
      fence = f[2];
      add(t, i);
      prevText = false;
      continue;
    }
    const h = t.match(ATX);
    if (h) { heading(i, h[1].length, h[2] || ''); continue; }
    if (env) {
      add(t, i);
      if (new RegExp(`^[ \\t]*\\\\end\\{${env.replace(/\*/g, '\\*')}\\}`).test(t)) env = '';
      continue;
    }
    const b = t.match(BEGIN);
    if (b && t.indexOf(`\\end{${b[2]}}`, b[0].length) < 0) {
      if (VERBATIM_ENVS.has(b[2])) verb = b[2]; else env = b[2];
      add(t, i);
      prevText = false;
      continue;
    }
    if (!stack.length && META_OPEN.test(t) && !prevText) {
      // a slide's own block: jimbeamer stops there, since a document has no slides
      let j = i + 1;
      while (j < lines.length && lines[j].trim() && !META_CLOSE.test(lines[j]) && !FENCE.test(lines[j])) j++;
      if (j > i + 1 && j < lines.length && META_CLOSE.test(lines[j])) {
        const meta = parseMeta(lines.slice(i + 1, j));
        if (Object.keys(meta).some((k) => SLIDE_KEYS.has(k))) {
          const which = meta.title != null ? ` titled '${scalar(meta.title)}'` : meta.label != null ? ` labelled '${scalar(meta.label)}'` : '';
          items.push({ kind: 'error', n: i, text: `a '===' slide block${which} in a document: a document has no slides, and jimbeamer stops here and writes nothing. Write a heading instead.` });
          run = null;
          i = j;
          prevText = false;
          continue;
        }
      }
    }
    const u = t.match(/^ {0,3}(=+|-+)[ \t]*$/);
    if (u && prevText && run) {
      // a setext heading: the paragraph above is its text
      let k = run.lines.length;
      while (k > 0 && run.lines[k - 1].t.trim()) k--;
      const para = run.lines.splice(k);
      heading(para[0].n, u[1][0] === '=' ? 1 : 2, para.map((l) => l.t.trim()).join(' '));
      continue;
    }
    let d;
    if ((d = t.match(DIRECTIVE_END))) {
      const at = d[1] ? stack.lastIndexOf(d[1]) : stack.length - 1;
      if (at >= 0) stack = stack.slice(0, at);
    } else if (!ELSE.test(t) && (d = t.match(DIRECTIVE))) {
      if (d[1] === 'column' && stack.includes('column')) stack = stack.slice(0, stack.lastIndexOf('column'));
      stack.push(d[1]);
    }
    add(t, i);
    prevText = !!t.trim() && !/^[ \t]/.test(t) && !/^([-*+]|\d{1,9}[.)])([ \t]|$)/.test(t) && !d && !MACRO_LINE.test(t);
  }
  if (abs) endAbstract();
  return { items, abstract };
}

/** A document's heading: its text, and what its attribute list says (jimbeamer's document_heading_attributes). */
function documentHeading(text) {
  const m = text.match(HEADING_ATTRS);
  const out = { title: text.trim(), command: '', label: '', starred: false };
  if (!m) return out;
  out.title = text.slice(0, m.index).trim();
  for (const tok of m[1].trim().split(/\s+/)) {
    if (tok.startsWith('.') && DOC_LEVELS.includes(tok.slice(1))) out.command = tok.slice(1);
    else if (tok === '.unnumbered') out.starred = true;
    else if (tok.startsWith('#')) out.label = tok.slice(1);
    else if (tok.startsWith('label=')) out.label = tok.slice(6);
  }
  return out;
}

/**
 * What only a slide means in LaTeX written by hand (jimbeamer's check_latex), named as jimbeamer
 * names it: `\pause`, `\begin{frame}`, `\item<2>`, `\begin{block}<2>`, `[<+->]`. A command
 * given an overlay is named once, with it.
 */
export function slideOnlyIn(text) {
  const found = [];
  const add = (c, bare = '') => {
    if (found.includes(c)) return;
    const k = bare ? found.indexOf(bare) : -1;
    if (k >= 0) found[k] = c; else found.push(c);
  };
  const s = String(text);
  for (const m of s.matchAll(LATEX_TOKEN)) if (m[1] && SLIDE_ONLY_COMMANDS.has(m[1])) add(`\\${m[1]}`);
  for (const m of s.matchAll(LATEX_BEGIN)) if (SLIDE_ONLY_ENVIRONMENTS.has(m[1])) add(`\\begin{${m[1]}}`);
  for (const m of s.matchAll(OVERLAY_AFTER)) {
    if (m[1] === undefined || OVERLAY_COMMANDS.has(m[1])) add(m[0], m[1] && `\\${m[1]}`);
  }
  for (const m of s.matchAll(OVERLAY_OPTION)) add(m[0]);
  return found;
}

/**
 * Note what only a slide means, found in a document (not in an @if branch not taken, which
 * jimbeamer never looks at): whether there was any. A command named bare before and now with an
 * overlay is named with it, as jimbeamer does.
 */
function refuse(found, ctx) {
  if (!ctx.doc || ctx.notTaken || !found.length) return false;
  for (const c of found) {
    if (ctx.slideOnly.includes(c)) continue;
    const bare = c.match(/^\\[A-Za-z@]+(?=\*?<)/);
    const k = bare ? ctx.slideOnly.indexOf(bare[0]) : -1;
    if (k >= 0) ctx.slideOnly[k] = c; else ctx.slideOnly.push(c);
  }
  return true;
}

const slideOnlyWhy = (found) => `${found.map((c) => `'${c}'`).join(', ')} ${found.length > 1 ? 'are' : 'is'} for slides, and a`
  + ' document has none: jimbeamer stops, and writes nothing. Remove it, or keep it inside an @if.';

/** Inline HTML for a construct, marked as the error it is in a document when `found` is not empty. */
function slideOnlyMark(found, html, ctx) {
  if (!refuse(found, ctx)) return html;
  const shown = /<(?:img|math)\b/.test(html) || html.replace(/<[^>]*>/g, '').trim() ? html : escapeHtml(found.join(' '));
  return `<span class="jb-error jb-slideonly" title="${escapeHtml(slideOnlyWhy(found))}">${shown}</span>`;
}

/** The same, as a block of its own above the construct ('' when there is nothing to say). */
function slideOnlyBlock(found, ctx, at = '') {
  return refuse(found, ctx) ? `<div class="jb-error jb-errorblock"${at}>${escapeHtml(slideOnlyWhy(found))}</div>` : '';
}

/**
 * A document (`documentclass:` anything but beamer), shown as the preview shows Markdown (one
 * page, no page breaks; .jb-paper is only the text's box, which `\textwidth` and the like are
 * measured against), with what the class makes of it: \maketitle's title block, the abstract, the table of contents, numbered headings (by
 * their level, counted down from \section, or \chapter in book and its kind, or `top-level`),
 * the body as a deck's (columns side by side, as paracol sets them; theorems and figures
 * numbered; what only a slide means marked as the error it is, and named at the top, as
 * jimbeamer names it all before it stops), and the footnotes at the end.
 */
function renderDocument(lines, start, meta, scan, opts) {
  const cls = documentClass(meta);
  const chapters = CHAPTER_CLASSES.has(cls);
  let top = scalar(meta['top-level']).trim().replace(/^\\/, '');
  if (!DOC_LEVELS.includes(top)) top = chapters ? 'chapter' : 'section';
  const asked = fontSize(meta);
  const pt = [10, 11, 12].includes(asked) ? asked : 10;
  // the text's width and height in mm: LaTeX's for the type size, or what `geometry` leaves
  let textW = { 10: 345, 11: 360, 12: 390 }[pt] * 0.3515;
  const textH = { 10: 550, 11: 592, 12: 608 }[pt] * 0.3515;
  const geometry = scalar(meta.geometry);
  const a4 = /a4paper/.test(`${geometry} ${scalar(meta.classoption)}`);
  const paperW = a4 ? 210 : 215.9;
  const mm = (v, u) => +v * { mm: 1, cm: 10, in: 25.4, pt: 0.3515 }[u];
  const tw = geometry.match(/(?:^|[,\s])textwidth=(\d+(?:\.\d+)?|\.\d+)(mm|cm|in|pt)/);
  const margin = geometry.match(/(?:^|[,\s])(?:margin|hmargin)=(\d+(?:\.\d+)?|\.\d+)(mm|cm|in|pt)/);
  if (tw) textW = mm(tw[1], tw[2]);
  else if (margin) textW = paperW - 2 * mm(margin[1], margin[2]);
  textW = Math.min(Math.max(textW, 60), 400);
  const ctx = makeContext(meta, opts, scan, {
    doc: true, width: textW, paperW, paperH: a4 ? 297 : 279.4, textW: 100, textH: 100 * textH / textW, basePt: NORMALSIZE[pt],
  });
  const { items, abstract } = splitDocument(lines, start, scan.skip);
  lines = null;

  // the headings' commands and numbers first: the table of contents needs them
  const LEVEL = { part: -1, chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 5 };
  const depth = chapters ? 2 : 3; // secnumdepth, and tocdepth
  const count = {};
  let anchors = 0;
  for (const it of items) {
    if (it.kind !== 'heading') continue;
    const h = documentHeading(it.text);
    const cmd = h.command || DOC_LEVELS[Math.min(DOC_LEVELS.indexOf(top) + it.level - 1, DOC_LEVELS.length - 1)];
    Object.assign(it, { cmd, title: h.title, id: ID_PREFIX + (h.label || `jb-sec-${++anchors}`), number: '', toc: false });
    if (h.starred || LEVEL[cmd] > depth) continue;
    count[cmd] = (count[cmd] || 0) + 1;
    if (cmd !== 'part') for (const c of DOC_LEVELS.slice(DOC_LEVELS.indexOf(cmd) + 1)) count[c] = 0;
    it.number = cmd === 'part' ? roman(count.part).toUpperCase()
      : DOC_LEVELS.slice(chapters ? 1 : 2, DOC_LEVELS.indexOf(cmd) + 1).map((c) => count[c] || 0).join('.');
    it.toc = true;
  }

  const parts = [];
  const words = ctx.words;
  if (meta.abstract != null) {
    parts.push(`<div class="jb-error jb-errorblock" data-line="0">'abstract:' in the metadata is not read: write the abstract in the body, as '@abstract' … '@end abstract'</div>`);
  }
  if (asBool(meta.titlepage, !!meta.title)) {
    // \maketitle: the subtitle under the title, each institute a line above the date
    const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
    const row = (c, html) => (html ? `<div class="${c}">${html}</div>` : '');
    parts.push(`<div class="jb-maketitle" data-line="0">${row('jb-title', metaInline(meta.title, ctx))}${row('jb-subtitle', metaInline(meta.subtitle, ctx))}`
      + row('jb-author', list(meta.author).map((a) => `<span>${metaInline(a, ctx)}</span>`).join(''))
      + row('jb-institute', list(meta.institute).map((a) => `<span>${metaInline(a, ctx)}</span>`).join(''))
      + `${row('jb-date', metaInline(meta.date, ctx))}</div>`);
  }
  if (abstract) {
    const quote = NO_ABSTRACT.has(cls);
    parts.push(`<div class="jb-abstract${quote ? ' jb-abstract-quote' : ''}" data-line="${abstract.n}">`
      + `<div class="jb-abstract-title">${escapeHtml(words.abstract)}${quote ? '.' : ''}</div>${renderFlow(bodyTree(abstract.lines).children, ctx)}</div>`);
  }
  if (asBool(meta.toc)) {
    ctx.inToc = true;
    const entries = items.filter((it) => it.kind === 'heading' && it.toc).map((it) => `<li class="jb-toc-${it.cmd}"><a href="#${escapeHtml(it.id)}">`
      + `${it.number ? `<span class="jb-secnum">${escapeHtml(it.number)}</span>` : ''}${titleMd(it.title, ctx)}</a></li>`);
    ctx.inToc = false;
    parts.push(`<div class="jb-doctoc"><div class="jb-doctoc-title">${escapeHtml(words.contents)}</div><ul>${entries.join('')}</ul></div>`);
  }
  for (const it of items) {
    if (it.kind === 'lines') parts.push(renderFlow(bodyTree(it.lines).children, ctx));
    else if (it.kind === 'error') parts.push(`<div class="jb-error jb-errorblock" data-line="${it.n}">${escapeHtml(it.text)}</div>`);
    else {
      const at = ` data-line="${it.n}" id="${escapeHtml(it.id)}"`;
      const title = titleMd(it.title, ctx);
      const num = escapeHtml(it.number);
      const tagName = DOC_TAGS[it.cmd];
      if (it.cmd === 'part' || it.cmd === 'chapter') {
        const name = it.number ? `<span class="jb-${it.cmd}name">${escapeHtml(it.cmd === 'part' ? words.part : words.chapter)} ${num}</span>` : '';
        parts.push(`<${tagName} class="jb-h jb-${it.cmd}"${at}>${name}<span>${title}</span></${tagName}>`);
      } else {
        parts.push(`<${tagName} class="jb-h jb-${it.cmd}"${at}>${num ? `<span class="jb-secnum">${num}</span>` : ''}${title}</${tagName}>`);
      }
    }
  }
  parts.push(footnotes(ctx, 'section'));
  // what only a slide means, all of it at once, as jimbeamer reports it before it stops
  if (ctx.slideOnly.length) {
    parts.unshift(`<div class="jb-error jb-errorblock jb-refused" data-line="0">jimbeamer writes nothing for this document: a document cannot hold what only a slide means (${escapeHtml(ctx.slideOnly.map((c) => `'${c}'`).join(', '))}). Remove it, or keep it inside an @if.</div>`);
  }
  return `<div class="jb-doc"${langAttr(meta)}><div class="jb-paper">\n${parts.filter(Boolean).join('\n')}\n</div></div>`;
}

function roman(n) {
  const r = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let out = '';
  for (const [v, s] of r) while (n >= v) { out += s; n -= v; }
  return out;
}

/** A sequence of body nodes: runs of lines as Markdown (raw LaTeX in them as tokens), directives as boxes. */
function renderFlow(children, ctx) {
  const parts = [];
  let seg = [];
  const flush = () => {
    if (seg.length) parts.push(renderSegment(seg, ctx));
    seg = [];
  };
  // (an environment on the line after another: one paragraph in LaTeX, and app.css sets the
  // second closer; a blank line between them is a paragraph break, as jimbeamer keeps it since
  // its #60)
  let afterRaw = false;
  for (const c of children) {
    const joined = afterRaw && c.raw !== undefined;
    afterRaw = c.raw !== undefined;
    if (c.dir !== undefined) {
      flush();
      parts.push(renderDirective(c, ctx));
      continue;
    }
    if (c.md !== undefined) {
      seg.push({ t: c.md, n: c.n, code: c.code });
      continue;
    }
    const name = c.macro !== undefined ? (c.macro.match(/^\\([A-Za-z@]+)/) || [])[1] : '';
    // (made when the text around them is read, in order: a definition holds from where it is)
    const make = () => {
      let block;
      let inl;
      if (c.def) return defineLines(c.macro, ctx);
      if (c.raw !== undefined) {
        // (verbatim is never looked at for what only a slide means; anything else is)
        const refused = ctx.doc && !VERBATIM_ENVS.has(c.raw) ? slideOnlyBlock(slideOnlyIn(c.text), ctx) : '';
        block = refused + rawEnvironment(c.raw, c.text, ctx);
        if (joined && !ctx.doc && MATH_ENVS.has(c.raw)) block = block.replace(/ class="/, ' class="jb-joined ');
        inl = `<span class="jb-inlineblock">${block}</span>`;
      } else if (c.math !== undefined) {
        block = mathHtml(c.math, true, ctx);
        inl = block;
      } else if (PAUSE_NAMES.has(name) && /^\\[A-Za-z@]+$/.test(c.macro) && !ctx.doc) {
        block = `<div class="jb-pause"${ovData('pause')} title="the next overlay starts here (\\pausex)"><span>pause</span></div>`;
        inl = `<span class="jb-pause-mark"${ovData('pause')} title="the next overlay starts here (\\pausex)">pause</span>`;
      } else {
        inl = slideOnlyMark(ctx.doc ? slideOnlyIn(c.macro) : [], latexInline(c.macro, ctx), ctx);
        // a line of nothing but space (\vspace, \vfill, \medskip): the space itself, a block
        // in the frame's body (where a \vfill can grow)
        block = SKIPS_ONLY.test(inl) ? inl.trim().replace(/>\s+</g, '><').replaceAll('<span', '<div').replaceAll('</span>', '</div>')
          : `<div class="jb-latexline">${inl}</div>`;
      }
      return { html: inl, block };
    };
    // (a pause in a document's @if branch not taken: nothing at all)
    if (PAUSE_NAMES.has(name) && ctx.doc && /^\\[A-Za-z@]+$/.test(c.macro) && !refuse(slideOnlyIn(c.macro), ctx)) continue;
    const t = token(ctx, make, c.math ?? c.macro ?? c.text);
    // at the margin under a paragraph, an environment or maths starts a block of its own; a
    // pause, or anything indented into a list item, goes on in the paragraph or item
    const own = !c.indent && c.macro === undefined;
    if (own && seg.length && seg[seg.length - 1].t.trim()) seg.push({ t: '', n: c.n });
    seg.push({ t: c.indent + t, n: c.n, code: false });
    if (own) seg.push({ t: '', n: c.n });
  }
  flush();
  return parts.join('\n');
}

/** Lines of Markdown (with tokens) as HTML, their data-line put back to the deck's lines. */
function renderSegment(seg, ctx) {
  const lines = [];
  const map = [];
  let run = [];
  ctx.lists = new Map();
  const flushRun = () => {
    if (!run.length) return;
    // jimbeamer's list markers as Markdown's; a separator where a new list starts that
    // Markdown would take for the one before going on
    const rows = [];
    for (const r of run) {
      const m = listMarker(r.t, ctx);
      if (m.split !== undefined) rows.push({ t: `${m.split}<!-- -->`, n: r.n });
      rows.push({ t: m.line, n: r.n });
    }
    const text = pipeTables(rows.map((r) => r.t), ctx);
    text.split('\n').forEach((l, k) => { lines.push(l); map.push(rows[Math.min(k, rows.length - 1)].n); });
    run = [];
  };
  for (const r of seg) {
    if (r.code) {
      flushRun();
      lines.push(r.t);
      map.push(r.n);
    } else run.push(r);
  }
  flushRun();
  let html = renderMarkdown(lines.join('\n'), { ...ctx.opts, frontMatter: false });
  html = html.replace(/ data-line="(\d+)"/g, (_, k) => ` data-line="${map[+k] ?? map[map.length - 1] ?? 0}"`);
  return fill(html, ctx);
}

const TABLE_DELIM = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const TABLE_END = /^[ \t]*$|^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/;
// (pandoc's `columns`: a row wider than this as written makes the table a tabularx, which wraps)
const TABLE_WRAP_WIDTH = 72;

/** A pipe table's row as its cells, as GitHub (and marko) split it: at every `|` but `\|`. */
function tableCells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [''];
  for (let k = 0; k < s.length; k++) {
    if (s[k] === '\\' && s[k + 1] === '|') {
      cells[cells.length - 1] += '|';
      k++;
    } else if (s[k] === '|') cells.push('');
    else cells[cells.length - 1] += s[k];
  }
  return cells.map((c) => c.trim());
}

/**
 * Lines of Markdown read as inlinePre reads them, but a pipe table's rows cell by cell: the row
 * is split before anything else is read, so a `|` in maths or code ends the cell, and `\|` is
 * one that does not (jimbeamer's rule, and GitHub's). The table is marked (a token in its first
 * cell) as jimbeamer sets it (see fill): a booktabs tabular, or a tabularx that wraps when a
 * row (the delimiter row aside) is wider than TABLE_WRAP_WIDTH as written, its line's end and all.
 */
function pipeTables(lines, ctx) {
  const out = [];
  let from = 0;
  const flush = (to) => {
    if (to > from) out.push(inlinePre(lines.slice(from, to).join('\n'), ctx));
    from = to;
  };
  for (let i = 0; i + 1 < lines.length; i++) {
    const head = lines[i];
    if (!head.includes('|') || !TABLE_DELIM.test(lines[i + 1])
      || tableCells(head).length !== tableCells(lines[i + 1]).length) continue;
    let end = i + 2;
    while (end < lines.length && !TABLE_END.test(lines[end])) end++;
    flush(i);
    const rows = [i];
    for (let k = i + 2; k < end; k++) rows.push(k);
    const wide = rows.some((k) => lines[k].replace(/^[ \t]+/, '').length + 1 > TABLE_WRAP_WIDTH);
    const mark = token(ctx, '', '');
    ctx.tokens[ctx.tokens.length - 1].table = { wide };
    for (const k of rows) {
      const indent = lines[k].match(/^[ \t]*/)[0];
      const cells = tableCells(lines[k]).map((c) => inlinePre(c, ctx).replace(/\|/g, '\\|'));
      if (k === i) cells[0] = mark + cells[0];
      out.push(`${indent}| ${cells.join(' | ')} |`);
      if (k === i) out.push(lines[i + 1]);
    }
    from = end;
    i = end - 1;
  }
  flush(lines.length);
  return out.join('\n');
}

/** Text as one line of Markdown, inline (a title, a block's caption). */
function inlineMd(text, ctx) {
  if (text == null || text === '') return '';
  let t = String(text).replace(/\s*\n\s*/g, ' ').trim();
  // block-shaped text is not a block here: '1. Introduction' is a title (Markdown's escape
  // goes before punctuation: '1\. Introduction')
  if (/^\d{1,9}[.)](?:\s|$)/.test(t)) t = t.replace(/^(\d+)/, '$1\\');
  else if (/^(?:#{1,6}(?:\s|$)|[-*+>](?:\s|$)|`{3,}|~{3,}|=+$|-+$|<)/.test(t)) t = `\\${t}`;
  const html = fill(renderMarkdown(inlinePre(t, ctx), { ...ctx.opts, frontMatter: false }), ctx).trim();
  // (no data-line: the text's lines are not the deck's; a lone image, a figure, kept its
  // line 0, which said the title was the deck's first line, and moved with the frame (#132))
  return html.replace(/^<p[^>]*>/, '').replace(/<\/p>$/, '').replace(/ data-line="\d+"/g, '');
}

/** A metadata value that becomes prose: LaTeX when it holds a backslash, Markdown otherwise. */
function metaInline(value, ctx) {
  if (value == null) return '';
  const v = scalar(value);
  return v.includes('\\') ? slideOnlyMark(ctx.doc ? slideOnlyIn(v) : [], latexInline(v, ctx), ctx) : inlineMd(v, ctx);
}

// ---------------------------------------------------------------- tokens

/**
 * A placeholder for HTML made here, put in the Markdown and replaced after it is rendered.
 * `html` may be a function, giving {html, block, silent}: called when the Markdown around it
 * is read (inlinePre), so that what it does (a definition) comes in the order it is written.
 */
function token(ctx, html, plain = '', block = null) {
  ctx.tokens.push(typeof html === 'function' ? { lazy: html, html: '', plain: String(plain), block: null } : { html, plain: String(plain), block });
  return `${S0}${(ctx.tokens.length - 1).toString(36)}${S1}`;
}

/** The token `t`, made if it is still to be. */
function force(t) {
  if (t && t.lazy) {
    const f = t.lazy;
    t.lazy = null;
    Object.assign(t, f());
  }
  return t;
}

/** Put the tokens' HTML in place of their placeholders (as text inside a tag's attributes). */
function fill(html, ctx) {
  const T = ctx.tokens;
  const at = (k) => force(T[parseInt(k, 36)]) || { html: '', plain: '' };
  // a pipe table, as jimbeamer sets it: ruled the booktabs way, centred, and across the line
  // when it wraps; a header that is all blank left out, rule and all
  html = html.replace(/<table\b([^>]*)>(\s*<thead>\s*<tr>\s*<th\b[^>]*>)\uE000([0-9a-z]+)\uE001/g,
    (all, a, head, k) => (at(k).table ? `<table${a} class="jb-pipe${at(k).table.wide ? ' jb-pipe-wide' : ''}">${head}` : all));
  html = html.replace(/(<table\b[^>]*class="jb-pipe[^"]*">)\s*<thead>\s*<tr>(?:<th\b[^>]*><\/th>)*<\/tr>\s*<\/thead>/g, '$1');
  // a lettered or roman list: its style on the <ol>
  html = html.replace(/<ol\b([^>]*)>(\s*<li\b[^>]*>(?:<p\b[^>]*>)?)\uE000([0-9a-z]+)\uE001/g,
    (all, a, li, k) => (at(k).list ? `<ol class="jb-ol-${at(k).list === at(k).list.toLowerCase() ? 'lower' : 'upper'}-${/i/i.test(at(k).list) ? 'roman' : 'alpha'}"${a}>${li}` : all));
  // an image's attributes: on the image (and the placeholder gone even when none was
  // understood, or the image would no longer be alone in its paragraph, and lose its caption)
  html = html.replace(/(<img\b[^>]*?)(\s*\/?>)\uE000([0-9a-z]+)\uE001/g, (all, a, b, k) => (at(k).img !== undefined ? `${a}${at(k).img}${b}` : all));
  // a token alone in a paragraph: its block form
  html = html.replace(/<p( data-line="\d+")?>\uE000([0-9a-z]+)\uE001<\/p>/g, (all, line, k) => {
    if (at(k).silent) return '';
    const b = at(k).block;
    return b ? b.replace(/^<(\w+)/, `<$1${line || ''}`) : all;
  });
  // a lone image with alt text: a figure, captioned
  // (numbered in a document, as LaTeX numbers a figure; on a slide, beamer does not)
  html = html.replace(/<p( data-line="\d+")?>(<img\b[^>]*\balt="([^"]+)"[^>]*>)<\/p>/g, (_, line, img, alt) => {
    const label = ctx.doc ? `${ctx.words.figure} ${++ctx.figures}:` : `${ctx.words.figure}:`;
    return `<figure class="jb-figure"${line || ''}>${img}<figcaption><span class="jb-figlabel">${escapeHtml(label)}</span> ${alt}</figcaption></figure>`;
  });
  html = html.replace(/<[^>]*>|[^<]+/g, (chunk) => (chunk[0] === '<'
    ? chunk.replace(TOKEN, (_, k) => escapeHtml(at(k).plain))
    : chunk.replace(TOKEN, (_, k) => at(k).html)));
  // an \hfill in a paragraph, or in a list item's text: its line made a row
  if (!html.includes('jb-hfill')) return html;
  return html
    .replace(/(<p\b[^>]*>)((?:(?!<\/?p\b)[\s\S])*?)(<\/p>)/g, (all, o, inner, c) => (inner.includes('jb-hfill') ? o + hfillLines(inner) + c : all))
    .replace(/(<li\b[^>]*>)((?:(?!<\/?(?:li|ul|ol|dl|p|div|table|pre|blockquote)\b)[\s\S])+)/g, (all, o, inner) => (inner.includes('jb-hfill') ? o + hfillLines(inner) : all));
}

// ---------------------------------------------------------------- Markdown, before marko would see it

const OPENS_AFTER = new Set([...' \t\n([{<‘“–—-/']);
const AUTOLINK = /<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>@]+)>/y;
const TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?\/?>/y;
const MATH = /\$(?!\$)((?:[^$\n\\]|\\.)+?)(?<!\\)\$/y;
// ==x==, =+=x==, =-=x==; a repeated sign raises the level (=++=x==), and the plain one's sign
// is '=' itself (===x==); the closer is == whatever the opener
// (read by hand below: its text holds no '==', so it closes at the next one, or not at all)
const HIGHLIGHT_OPEN = /=(\++|-+|=*)=(?![=\s])/y;
const STRIKE = /~~(?![~\s])((?:[^~]|~(?!~))+?)(?<!\s)~~(?!~)/y;
const SPAN = /\[((?:[^[\]]|\\.)+)\]\{([^{}\n]*)\}/y;
const IMAGE = /!\[([^\]]*)\]\([ \t]*(<?[^)\s>]*>?)((?:[ \t]+(["'])[^\n]*?\4)?)[ \t]*\)(?:[ \t]*\{([^{}]*)\})?/y;
const STOPS = /[\\`$<[\]!=~"\uE000-]/g;
const TEXT_ACCENT = /\\(['`^"~=.])(\{[A-Za-z]\}|[A-Za-z])/y;

const ROMAN = /^m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,3})$/i;

/** What `body` counts to in the style `counter` ('1', 'a', 'A', 'i', 'I'), or null (jimbeamer's marker_value). */
function markerValue(body, counter) {
  if (counter === '1') return /^\d+$/.test(body) ? +body : null;
  const lower = body === body.toLowerCase();
  if (counter === 'i' || counter === 'I') {
    return ROMAN.test(body) && lower === (counter === 'i') ? romanValue(body.toLowerCase()) : null;
  }
  return body.length === 1 && /[A-Za-z]/.test(body) && lower === (counter === 'a') ? body.toLowerCase().charCodeAt(0) - 96 : null;
}

/**
 * A line with one of the ordered list markers jimbeamer adds — (a), b), (iv), (1) — as
 * Markdown's (`N.` for a parenthesised one, `N)` otherwise, and a token saying how it counts).
 * As jimbeamer's list_marker and same_list_family: the first marker of a list settles its
 * style (a lone i is roman, any other letter alphabetic), and a marker goes on with the list
 * when it reads in that style, written the same way. `split`: the indentation of a separator
 * to put before it, when it starts a list that Markdown would take for the last one going on.
 * @returns {{line: string, split?: string}}
 */
function listMarker(line, ctx) {
  const m = line.match(LIST_MARK);
  if (!m) {
    // a Markdown `1.` / `1)` list: one of jimbeamer's before it (as Markdown has it, the same
    // marker) is another list
    const md = line.match(/^([ \t]*)\d{1,9}([.)])[ \t]/);
    if (md) {
      const ind = md[1].length;
      for (const k of ctx.lists.keys()) if (k > ind) ctx.lists.delete(k);
      const open = ctx.lists.get(ind);
      ctx.lists.set(ind, { delim: md[2], counter: '1', md: true });
      return { line, split: open && !open.md && mdDelim(open.delim) === md[2] ? md[1] : undefined };
    }
    // anything but a continuation ends the lists it is not indented into
    if (line.trim()) {
      const ind = line.match(/^[ \t]*/)[0].length;
      for (const k of ctx.lists.keys()) if (k >= ind) ctx.lists.delete(k);
    }
    return { line };
  }
  const ind = m[1].length;
  for (const k of ctx.lists.keys()) if (k > ind) ctx.lists.delete(k);
  const body = m[3] ?? m[4];
  const delim = m[2][0] === '(' ? '(' : ')';
  const open = ctx.lists.get(ind);
  let counter = open && !open.md && open.delim === delim && markerValue(body, open.counter) !== null ? open.counter : null;
  let split;
  if (!counter) {
    if (/^\d+$/.test(body)) counter = '1';
    else if ((body.length > 1 || body.toLowerCase() === 'i') && ROMAN.test(body)) counter = body === body.toLowerCase() ? 'i' : 'I';
    else counter = body === body.toLowerCase() ? 'a' : 'A';
    if (open && (open.md ? open.delim : mdDelim(open.delim)) === mdDelim(delim)) split = m[1];
    ctx.lists.set(ind, { delim, counter });
  }
  const value = markerValue(body, counter) ?? 1;
  let tok = '';
  if (counter !== '1') {
    tok = token(ctx, '', '');
    ctx.tokens[ctx.tokens.length - 1].list = counter;
  }
  // (a) and a) are lists of their own, as * and - are
  return { line: `${m[1]}${value}${delim === '(' ? '.' : ')'}${m[5]}${tok}${line.slice(m[0].length)}`, split };
}

/** The Markdown marker a jimbeamer one is written as: `(a)` as `1.`, `a)` as `1)`. */
const mdDelim = (delim) => (delim === '(' ? '.' : ')');

function romanValue(s) {
  const v = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  let out = 0;
  for (let k = 0; k < s.length; k++) out += v[s[k]] < (v[s[k + 1]] || 0) ? -v[s[k]] : v[s[k]];
  return out;
}

/**
 * jimbeamer's inline constructs in Markdown text, made tokens (maths, raw LaTeX macros,
 * ==highlight==, [span]{.macro}, image attributes), and its typography (ties, dashes, smart
 * quotes); code spans, links' destinations, autolinks and HTML are left as they are. Keeps
 * the number of lines.
 */
function inlinePre(text, ctx) {
  if (ctx.depth > MAX_DEPTH) return text;
  ctx.depth++;
  const out = [];
  const n = text.length;
  let i = 0;
  let last = 0;
  const copy = (j) => { if (j > last) out.push(text.slice(last, j)); last = j; };
  const put = (s, j, swallowed) => {
    copy(i);
    out.push(s + '\n'.repeat((swallowed.match(/\n/g) || []).length));
    i = last = j;
  };
  const runs = codeRuns(text);
  let closeParen = -2;
  let closeDollars = -2;
  let lineEnd = -1;
  let dashLineEnd = -1;
  let nextDouble = -2;
  let dashLine = false;
  while (i < n) {
    STOPS.lastIndex = i;
    const hit = STOPS.exec(text);
    if (!hit) break;
    i = hit.index;
    const c = text[i];
    const prev = text[i - 1];
    if (c === S0) {
      // a token made before: made now, in the order of the text
      const e = text.indexOf(S1, i);
      if (e > i) force(ctx.tokens[parseInt(text.slice(i + 1, e), 36)]);
      i = e > i ? e + 1 : i + 1;
      continue;
    }
    if (c === '`') {
      let r = 1;
      while (text[i + r] === '`') r++;
      const e = runs(i + r, r);
      const blank = text.slice(i, e).search(/\n[ \t]*\n/);
      i = e >= 0 && blank < 0 ? e + r : i + r;
      continue;
    }
    if (c === '\\') {
      const d = text[i + 1];
      if (d && /[A-Za-z@]/.test(d)) {
        let end = macroEnd(text, i, BRACED_Y);
        const name = text.slice(i + 1, i + 65).match(/^[A-Za-z@]+/)[0];
        // a definition, all of it (its `[1]` too); a macro of the deck's own with its
        // arguments, or, as a control word does, the spaces after it
        const own = ctx.macros.get(name);
        if (!own && DEFINITION_LINE.test(text.slice(i, i + 32))) {
          const e = definitionEnd(text, i);
          if (e > end) end = e;
        } else if (own && (end === i + 1 + name.length || own.nargs > 0)) {
          end = Math.max(end, ownMacroEnd(text, i + 1 + name.length, own));
        }
        // TeX's own skips: the glue after them too (\hskip 1em plus 1fil)
        if (end === i + 1 + name.length && /^(?:[vh]skip|kern)$/.test(name)) {
          const g = readGlue(text.slice(0, text.indexOf('\n', end) < 0 ? n : text.indexOf('\n', end)), end, ctx, 'h');
          if (g) end = g.end;
        }
        // a symbol or a space with nothing after it takes the spaces after it, as in TeX (\quad b)
        if (end === i + 1 + name.length && !own && (Object.hasOwn(SYMBOLS, name) || SPACE_MACROS.has(name))) while (text[end] === ' ' || text[end] === '\t') end++;
        const src = text.slice(i, end);
        // (in a document, what only a slide means is marked as the error it is there)
        const found = ctx.doc ? slideOnlyIn(src) : [];
        if (PAUSE_NAMES.has(name) && src === `\\${name}`) {
          put(token(ctx, ctx.doc ? slideOnlyMark(found, '', ctx) : `<span class="jb-pause-mark"${ovData('pause')} title="the next overlay starts here">pause</span>`, ''), end, src);
        } else put(token(ctx, slideOnlyMark(found, latexInline(src, ctx), ctx), src), end, src);
        continue;
      }
      if (d === '(') {
        // (where the next \) and the line's end are, found again only once passed)
        if (closeParen !== -1 && closeParen < i + 2) closeParen = text.indexOf('\\)', i + 2);
        if (lineEnd < i) { lineEnd = text.indexOf('\n', i); if (lineEnd < 0) lineEnd = n; }
        const e = closeParen;
        if (e > 0 && e < lineEnd) {
          put(token(ctx, mathHtml(text.slice(i + 2, e), false, ctx), text.slice(i, e + 2)), e + 2, '');
          continue;
        }
      }
      // an accent, as LaTeX reads it: na\"ive, caf\'e (a \" before anything else is a quote)
      TEXT_ACCENT.lastIndex = i;
      const a = TEXT_ACCENT.exec(text);
      if (a) {
        const letter = a[2].replace(/[{}]/g, '');
        put(escapeHtml((letter + ACCENTS[a[1]]).normalize('NFC')), i + a[0].length, '');
        continue;
      }
      i += 2;
      continue;
    }
    if (c === '$') {
      if (text[i + 1] === '$') {
        if (closeDollars !== -1 && closeDollars < i + 2) closeDollars = text.indexOf('$$', i + 2);
        const e = closeDollars;
        const blank = e > 0 ? text.slice(i, e).search(/\n[ \t]*\n/) : 0;
        if (e > i + 2 && blank < 0) {
          const tex = text.slice(i + 2, e);
          put(token(ctx, mathHtml(tex, true, ctx), tex), e + 2, tex);
          continue;
        }
        i += 2;
        continue;
      }
      MATH.lastIndex = i;
      const m = prev !== '\\' && MATH.exec(text);
      if (m) {
        put(token(ctx, mathHtml(m[1], false, ctx), m[0]), i + m[0].length, '');
        continue;
      }
      i++;
      continue;
    }
    if (c === '<') {
      if (text.startsWith('<!--', i)) {
        const e = text.indexOf('-->', i + 4);
        i = e < 0 ? n : e + 3;
        continue;
      }
      AUTOLINK.lastIndex = i;
      if (AUTOLINK.test(text)) { i = AUTOLINK.lastIndex; continue; }
      TAG.lastIndex = i;
      if (TAG.test(text)) { i = TAG.lastIndex; continue; }
      i++;
      continue;
    }
    if (c === ']') {
      // a link's destination stays as written
      if (text[i + 1] === '(') {
        let depth = 0;
        let j = i + 1;
        for (; j < n; j++) {
          const ch = text[j];
          if (ch === '\\') { j++; continue; }
          if (ch === '\n' && text[j + 1] === '\n') break;
          if (ch === '(') depth++;
          else if (ch === ')' && --depth === 0) break;
        }
        i = j < n ? j + 1 : i + 2;
        continue;
      }
      i++;
      continue;
    }
    if (c === '!' && text[i + 1] === '[') {
      IMAGE.lastIndex = i;
      const m = IMAGE.exec(text);
      if (m && m[5] !== undefined) {
        const src = m[0].slice(0, m[0].lastIndexOf('{')).replace(/[ \t]+$/, '');
        copy(i);
        out.push(src);
        const t = token(ctx, '', '');
        ctx.tokens[ctx.tokens.length - 1].img = imageAttributes(m[5], ctx);
        out.push(t);
        i = last = i + m[0].length;
        continue;
      }
      i = m ? i + m[0].length : i + 1;
      continue;
    }
    if (c === '[') {
      if (text[i + 1] === '^' && !ctx.inNote) {
        FOOT_REF.lastIndex = i;
        const m = FOOT_REF.exec(text);
        if (m) {
          put(token(ctx, footnoteRef(m[1], ctx), m[0]), i + m[0].length, '');
          continue;
        }
      }
      SPAN.lastIndex = i;
      const m = SPAN.exec(text);
      if (m && m[1].search(/\n[ \t]*\n/) < 0) {
        const classes = [...m[2].matchAll(/\.([A-Za-z@][-\w@]*)/g)].map((x) => x[1]);
        if (classes.length) {
          let open = '';
          let close = '';
          for (const cls of classes) {
            const [o, e] = macroTags(cls, ctx);
            open += o;
            close = e + close;
          }
          const inner = inlinePre(m[1], ctx);
          copy(i);
          out.push(token(ctx, open, ''), inner, token(ctx, close, ''));
          i = last = i + m[0].length;
          continue;
        }
      }
      i++;
      continue;
    }
    if (c === '=') {
      HIGHLIGHT_OPEN.lastIndex = i;
      const m = prev !== '=' && prev !== '\\' && HIGHLIGHT_OPEN.exec(text);
      const from = i + (m ? m[0].length : 0);
      // the next '==' (found again only once passed: linear however many openers fail)
      if (m && nextDouble !== -1 && nextDouble < from) nextDouble = text.indexOf('==', from);
      const to = nextDouble;
      if (m && to > from && !/\s/.test(text[to - 1]) && text[to + 2] !== '=') {
        const signs = m[1];
        const plain = signs === '' || signs[0] === '=';
        const levels = ctx.highlights[plain ? '' : signs[0]];
        let o = '';
        let e = '';
        for (const name of levels[Math.min(plain ? signs.length + 1 : signs.length, levels.length) - 1]) {
          const [a, b] = macroTags(name, ctx);
          o += a;
          e = b + e;
        }
        copy(i);
        out.push(token(ctx, o, ''), inlinePre(text.slice(from, to), ctx), token(ctx, e, ''));
        i = last = to + 2;
        continue;
      }
      while (text[i] === '=') i++;
      continue;
    }
    if (c === '~') {
      let r = 1;
      while (text[i + r] === '~') r++;
      if (r === 2 && prev !== '\\') {
        STRIKE.lastIndex = i;
        const m = STRIKE.exec(text);
        if (m) {
          copy(i);
          out.push('~~', inlinePre(m[1], ctx), '~~');
          i = last = i + m[0].length;
          continue;
        }
      }
      if (r === 1 && prev !== '\\') {
        copy(i);
        out.push('\u00A0');
        i = last = i + 1;
        continue;
      }
      i += r;
      continue;
    }
    if (c === '"') {
      if (ctx.smart && prev !== '\\') {
        copy(i);
        out.push(i === 0 || OPENS_AFTER.has(prev) ? '“' : '”');
        i = last = i + 1;
        continue;
      }
      i++;
      continue;
    }
    if (c === '-') {
      let r = 1;
      while (text[i + r] === '-') r++;
      // -- and --- in prose, not a line of dashes (a rule, a setext underline); whether the
      // line is one is found once per line
      if (dashLineEnd < i) {
        const ls = text.lastIndexOf('\n', i - 1) + 1;
        dashLineEnd = text.indexOf('\n', i);
        if (dashLineEnd < 0) dashLineEnd = n;
        dashLine = /^[\s-]*$/.test(text.slice(ls, dashLineEnd));
      }
      if ((r === 2 || r === 3) && !dashLine && text[i + r] !== '>') {
        copy(i);
        out.push(r === 2 ? '–' : '—');
        i = last = i + r;
        continue;
      }
      i += r;
      continue;
    }
    i++;
  }
  copy(n);
  ctx.depth--;
  return out.join('');
}

/** The backtick runs of `text`: (from, len) → the first run of exactly `len` at or after `from`, or -1. */
function codeRuns(text) {
  const runs = new Map();
  for (let k = text.indexOf('`'); k >= 0; k = text.indexOf('`', k)) {
    const s = k;
    while (text[k] === '`') k++;
    if (!runs.has(k - s)) runs.set(k - s, []);
    runs.get(k - s).push(s);
  }
  return (from, len) => {
    const a = runs.get(len);
    if (!a) return -1;
    let lo = 0;
    let hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid] < from) lo = mid + 1; else hi = mid;
    }
    return lo < a.length ? a[lo] : -1;
  };
}

/** An image's `{width=0.5 height=3cm}` (or `width=20%`) as attributes the page sizes it by (see src/ui/preview.js). */
function imageAttributes(attrs, ctx) {
  let out = '';
  for (const m of attrs.matchAll(/([-\w]+)[ \t]*=[ \t]*("[^"]*"|'[^']*'|[^\s}]+)/g)) {
    const key = m[1];
    const v = m[2].replace(/^["']|["']$/g, '');
    if (key === 'width' || key === 'height') {
      // `20%` as pandoc reads it, and jimbeamer since 0.6: 0.2 of the text width (or height)
      const len = cssLength(relativeLength(v) ?? v, ctx, key === 'width' ? 'w' : 'h');
      if (len) out += ` data-jb-${key}="${escapeHtml(len)}"`;
    }
  }
  return out;
}

/**
 * A LaTeX length as CSS, against the slide (or the page): a bare number is a fraction of the
 * text width (or height), \textwidth & co. likewise; mm, cm, in, pt in the slide's own scale
 * (cqw: the deck is as wide as a slide, a document's page as its text); em as it is. '' when
 * it is none of these. ctx.width is the container's width in mm, ctx.textW and ctx.textH the
 * text area's in cqw.
 */
function cssLength(v, ctx, axis = 'w') {
  const s = String(v).trim();
  let m = s.match(/^(\d+(?:\.\d+)?|\.\d+)$/);
  const { textW, textH } = ctx;
  if (m) return axis === 'w' ? `${round(+m[1] * 100)}%` : `${round(+m[1] * textH)}cqw`;
  m = s.match(/^(\d+(?:\.\d+)?|\.\d+)?\s*\\(textwidth|linewidth|columnwidth|paperwidth|textheight|paperheight)$/);
  if (m) {
    const f = m[1] === undefined ? 1 : +m[1];
    if (m[2] === 'textheight') return `${round(f * textH)}cqw`;
    if (m[2] === 'paperheight') return `${round(f * 100 * ctx.paperH / ctx.width)}cqw`;
    if (m[2] === 'paperwidth') return `${round(f * 100 * ctx.paperW / ctx.width)}cqw`;
    return axis === 'w' ? `${round(f * 100)}%` : `${round(f * textW)}cqw`;
  }
  m = s.match(/^(\d+(?:\.\d+)?|\.\d+)\s*(mm|cm|in|pt|bp|em|ex)$/);
  if (m) {
    const mm = { mm: 1, cm: 10, in: 25.4, pt: 0.3515, bp: 0.3528 }[m[2]];
    if (!mm) return `${round(+m[1] * (m[2] === 'ex' ? 0.5 : 1))}em`;
    return `${round(+m[1] * mm * 100 / ctx.width)}cqw`;
  }
  return '';
}

const round = (x) => Math.round(x * 100) / 100;
const round3 = (x) => Math.round(x * 1000) / 1000 || 0;

// ---------------------------------------------------------------- space

// TeX's units in pt; the skips LaTeX and beamer have (their natural size, as beamer sets them)
const UNIT_PT = { pt: 1, bp: 72.27 / 72, mm: 72.27 / 25.4, cm: 722.7 / 25.4, in: 72.27, pc: 12, dd: 1238 / 1157, cc: 14856 / 1157, sp: 1 / 65536 };
const SPACE_MACROS = new Set(['vspace', 'hspace', 'addvspace', 'vskip', 'hskip', 'kern', 'vfill', 'vfil', 'vfilll', 'hfill', 'hfil',
  'hfilll', 'smallskip', 'medskip', 'bigskip', 'smallbreak', 'medbreak', 'bigbreak', 'newline', 'linebreak']);
const SKIP_PT = { smallskip: 3, medskip: 6, bigskip: 12, smallbreak: 3, medbreak: 6, bigbreak: 12 };
const NUMBER = String.raw`(\d+(?:\.\d*)?|\.\d+)`;
const UNIT = '(pt|bp|mm|cm|in|pc|dd|cc|sp|em|ex)';
// a length (sign, factor, unit or \macro, \stretch{n}'s n), and the glue's stretch after it
const LENGTH = new RegExp(String.raw`^\s*([-+]?)\s*${NUMBER}?\s*(?:${UNIT}|\\([A-Za-z@]+)(?:\s*\{\s*${NUMBER}\s*\})?)`);
const STRETCH = new RegExp(String.raw`^\s*plus\s*([-+]?)\s*${NUMBER}?\s*(?:(fil+)|${UNIT}|\\[A-Za-z@]+)`);
const SHRINK = new RegExp(String.raw`^\s*minus\s*[-+]?\s*${NUMBER}?\s*(?:fil+|${UNIT}|\\[A-Za-z@]+)`);

/**
 * TeX glue at text[from…] (`1em plus 2pt minus 1pt`, `-0.5\baselineskip`, `\fill`,
 * `\stretch{2}`): { len: its natural size in CSS, end } or, for glue that stretches without
 * end (\fill, `0pt plus 1fill`: its natural size is lost), { grow: how much, end }; null when
 * this page cannot read it.
 * `axis` 'v' or 'h'. Lengths are in the slide's own scale (cqw, as the deck's other sizes) or,
 * in a document, in ems of its type: what it shows is the preview's type, not LaTeX's page.
 */
function readGlue(text, from, ctx, axis) {
  const t = text.slice(from);
  const m = t.match(LENGTH);
  if (!m) return null;
  const sign = m[1] === '-' ? -1 : 1;
  const f = sign * (m[2] === undefined ? 1 : +m[2]);
  let end = m[0].length;
  const st = t.slice(end).match(STRETCH);
  if (st) end += st[0].length;
  const sh = t.slice(end).match(SHRINK);
  if (sh) end += sh[0].length;
  const unit = m[3];
  const mac = m[4];
  let grow = 0;
  let len = null;
  if (mac === 'fill' || mac === 'fil' || mac === 'filll') grow = f;
  else if (mac === 'stretch' && m[5] !== undefined) grow = f * +m[5];
  else if (unit || mac) len = glueLength(f, unit, mac, ctx, axis);
  if (len == null && !grow) return null;
  // glue that stretches without end (`0pt plus 1fill`) is a fill, whatever its natural size
  if (st && st[3]) grow = (st[1] === '-' ? -1 : 1) * (st[2] === undefined ? 1 : +st[2]);
  // (a fill that shrinks, which TeX has, is not read)
  if (grow) return grow > 0 ? { grow, end: from + end } : null;
  return { len, end: from + end };
}

/** f unit (or f \mac) as CSS: see readGlue. */
function glueLength(f, unit, mac, ctx, axis) {
  const pt = (x) => (ctx.doc ? `${round3(x / ctx.basePt)}em` : `${round3(x * 2540 / 72.27 / ctx.width)}cqw`);
  if (unit === 'em') return `${round3(f)}em`;
  if (unit === 'ex') return `${round3(f * 0.444)}em`;
  if (unit) return pt(f * UNIT_PT[unit]);
  switch (mac) {
    case 'baselineskip': case 'normalbaselineskip': return `${round3(f)}lh`;
    case 'parskip': case 'z@': return '0em';
    case 'p@': return pt(f);
    case 'parindent': return ctx.doc ? `${round3(1.5 * f)}em` : '0em';
    case 'smallskipamount': return pt(3 * f);
    case 'medskipamount': return pt(6 * f);
    case 'bigskipamount': return pt(12 * f);
    case 'textwidth': case 'linewidth': case 'columnwidth': case 'hsize':
      return axis === 'h' ? `${round3(f * 100)}%` : `${round3(f * ctx.textW)}cqw`;
    case 'textheight': case 'vsize': return `${round3(f * ctx.textH)}cqw`;
    case 'paperwidth': return `${round3(f * 100 * ctx.paperW / ctx.width)}cqw`;
    case 'paperheight': return `${round3(f * 100 * ctx.paperH / ctx.width)}cqw`;
    default: return null;
  }
}

/**
 * The space macros, at s[j…] after the name: { html, end }, or null when they are not written
 * so that this page can read them (then they are shown as written, as LaTeX it does not draw).
 * Vertical space is a block (`jb-vspace`, its height or, below zero, its bottom margin set by
 * ui.js from data-jb-vspace; `jb-vfill` grows in a slide's body, as beamer's \vfill does);
 * horizontal space an inline box (data-jb-hspace); \hfill, a flexible box that pushes the rest
 * of its line along (hfillLines).
 */
function spaceMacro(name, s, j, to, ctx) {
  const vspace = (len) => `<span class="jb-vspace" data-jb-vspace="${len}"></span>`;
  const vfill = (grow) => `<span class="jb-vfill"${grow === 1 ? '' : ` data-jb-grow="${round3(grow)}"`}></span>`;
  const hfill = (grow) => `<span class="jb-hfill"${grow === 1 ? '' : ` data-jb-grow="${round3(grow)}"`}> </span>`;
  const hspace = (len) => `<span class="jb-hspace" data-jb-hspace="${len}"></span>`;
  const space = (g, v) => (g.grow ? (v ? vfill(g.grow) : hfill(g.grow)) : v ? vspace(g.len) : hspace(g.len));
  if (Object.hasOwn(SKIP_PT, name)) return { html: vspace(glueLength(SKIP_PT[name], 'pt', '', ctx, 'v')), end: j };
  if (name === 'vfill' || name === 'vfil' || name === 'vfilll') return { html: vfill(1), end: j };
  if (name === 'hfill' || name === 'hfil' || name === 'hfilll') return { html: hfill(1), end: j };
  if (name === 'newline' || name === 'linebreak') {
    const o = name === 'linebreak' && s.slice(j, to).match(/^\[[^\]]*\]/);
    return { html: '<br>', end: j + (o ? o[0].length : 0) };
  }
  const v = name === 'vspace' || name === 'addvspace' || name === 'vskip';
  if (name === 'vskip' || name === 'hskip' || name === 'kern') {
    const g = readGlue(s.slice(0, to), j, ctx, v ? 'v' : 'h');
    return g && { html: space(g, v), end: g.end };
  }
  // \vspace{…}, \hspace{…} (and their stars): the argument all glue, or unread
  let k = j;
  while (k < to && /\s/.test(s[k])) k++;
  if (s[k] !== '{') return null;
  const c = matchingBrace(s, k);
  if (c < 0 || c >= to) return null;
  const arg = s.slice(k + 1, c);
  const g = readGlue(arg, 0, ctx, v ? 'v' : 'h');
  if (g && !arg.slice(g.end).trim()) return { html: space(g, v), end: c + 1 };
  const code = `<code class="jb-tex" title="LaTeX this page does not draw: a length it cannot read">${escapeHtml(s.slice(s.lastIndexOf('\\', j - 1), c + 1))}</code>`;
  return { html: v ? `<span class="jb-vspace jb-unread">${code}</span>` : code, end: c + 1 };
}

const SKIPS_ONLY = /^\s*(?:<span class="jb-v(?:space|fill)"(?: data-jb-[a-z]+="[^"]*")?><\/span>\s*)+$/;
const VOID_TAGS = new Set(['br', 'img', 'hr', 'input', 'wbr', 'col', 'source']);
const BLOCK_TAGS = /^<(?:div|p|ul|ol|dl|li|table|pre|figure|blockquote|section|h\d)\b/;

/**
 * An \hfill pushes what follows it on its line to the end of the line: each line of `html`
 * (lines are split at a <br> outside any element) with an \hfill outside any element is made a
 * row (`jb-hline`, a flex box) in which the \hfill grows. Lines that hold a block, or nothing
 * but the \hfill, are left as they are (there it is a space).
 */
function hfillLines(html) {
  if (!html.includes('jb-hfill')) return html;
  const lines = [];
  let depth = 0;
  let start = 0;
  let fills = false;
  let blocks = false;
  const tags = /<(\/?)([A-Za-z][\w-]*)[^>]*>/g;
  let m;
  const cut = (at) => { lines.push({ html: html.slice(start, at), fills: fills && !blocks }); fills = false; blocks = false; };
  while ((m = tags.exec(html))) {
    const tag = m[2].toLowerCase();
    if (BLOCK_TAGS.test(m[0]) || /^<\/(?:div|p|ul|ol|dl|li|table|pre|figure|blockquote|section|h\d)>/.test(m[0])) blocks = true;
    if (VOID_TAGS.has(tag) || m[0].endsWith('/>')) {
      if (tag === 'br' && depth === 0) { cut(m.index); start = tags.lastIndex; }
      continue;
    }
    if (m[1]) { depth--; continue; }
    if (depth === 0 && tag === 'span' && /^<span class="jb-hfill"/.test(m[0])) fills = true;
    depth++;
  }
  if (depth !== 0) return html;
  cut(html.length);
  let out = '';
  let afterRow = false;
  lines.forEach((l, k) => {
    const row = l.fills && l.html.replace(/<span class="jb-hfill"[^>]*> <\/span>/g, '').trim() !== '';
    if (k > 0 && !afterRow) out += '<br>';
    out += row ? `<span class="jb-hline">${l.html}</span>` : l.html;
    afterRow = row;
  });
  return out;
}

// ---------------------------------------------------------------- directives

function renderDirective(node, ctx) {
  const name = node.dir;
  let args = node.args;
  const ov = args.match(/^[ \t]*(<[^>\n]*>)/);
  const overlay = ov ? ov[1] : '';
  if (ov) args = args.slice(ov[0].length);
  args = args.trim();
  const at = ` data-line="${node.n}"`;
  if (name === 'if' || name === 'ifnot') return directive(node, name, args, overlay, at, ctx);
  // in a document, what only a slide means is an error: an overlay, a slide's directive, and in
  // an argument written as LaTeX what is in LaTeX (marked above the directive, shown as on a
  // slide); and how deep in directives this is decides whether paracol can set columns
  let refused = '';
  if (ctx.doc) {
    const found = overlay ? [`@${name}${overlay}`] : SLIDE_ONLY_DIRECTIVES.has(name) ? [`@${name}`] : [];
    if (/^[[{<]/.test(args)) found.push(...slideOnlyIn(args));
    refused = slideOnlyBlock(found, ctx, at);
  }
  ctx.dirDepth++;
  try {
    // (an environment: a group, for the macros defined in it)
    return refused + scoped(ctx, () => directive(node, name, args, overlay, at, ctx));
  } finally {
    ctx.dirDepth--;
  }
}

/**
 * The fraction of the line each of a document's `@columns` gets from paracol (jimbeamer's
 * column_ratios: their widths, `0.4` or `40%`, scaled to fill the line, to four places), or
 * null when paracol cannot set them and the template's minipages do: a column with no width, or
 * one that is no fraction of the line (`4cm`, `{0.3\textwidth}`), anything outside a column,
 * fewer than two columns. (Inside another directive the caller does not ask.)
 */
function columnRatios(node) {
  const widths = [];
  for (const c of node.children) {
    if (c.md !== undefined && !c.code && !c.md.trim()) continue;
    if (c.dir !== 'column') return null;
    const f = relativeLength(c.args.trim());
    if (f == null || !(+f > 0)) return null;
    widths.push(+f);
  }
  if (widths.length < 2) return null;
  const total = widths.reduce((a, b) => a + b, 0);
  return widths.map((w) => Math.round(w / total * 1e4) / 1e4);
}

/**
 * A column's width on a slide: a fraction of the text's width as one of the slide's (cqw), since
 * beamer spreads columns across the whole slide, the room they leave shared out before, between
 * and after them, and the row of them is as wide as the slide (app.css).
 */
function columnWidth(len, ctx) {
  const pct = !ctx.doc && len.match(/^(\d+(?:\.\d+)?|\.\d+)%$/);
  return pct ? `${round(+pct[1] * ctx.textW / 100)}cqw` : len;
}

/**
 * A friendly width (`@column 0.3`, `@column 30%`) as the fraction of the line it is, as a string
 * (jimbeamer's relative_length): null for anything else, such as `4cm`, a length already.
 */
function relativeLength(text) {
  if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return text;
  const m = text.match(/^(\d+(?:\.\d+)?|\.\d+)%$/);
  return m ? String(+(Number(m[1]) / 100).toPrecision(12)) : null;
}

function directive(node, name, args, overlay, at, ctx) {
  const tag = (text, ov = false) => `<span class="jb-tag${ov ? ' jb-ovtag' : ''}">${escapeHtml(text)}</span>`;
  const ovTag = overlay ? tag(overlay, true) : '';
  // (what the preview steps through a deck's slides by; a document has none)
  const ovAt = (mode) => (ctx.doc ? '' : ovData(mode, overlay));
  const flow = (children) => renderFlow(children, ctx);

  if (name === 'if' || name === 'ifnot') {
    const v = args.match(/^(?:![ \t]*)*[^\s]*/)[0];
    const keepFirst = holds(ctx, name, v);
    const first = node.elseAt >= 0 ? node.children.slice(0, node.elseAt) : node.children;
    const second = node.elseAt >= 0 ? node.children.slice(node.elseAt) : [];
    const skipped = (children, what) => {
      if (!children.length) return '';
      ctx.notTaken++;
      // what it numbers LaTeX never sees: the counters (and its footnotes) are put back after
      const { equations, theorems, figures, noteCount, noteNums, noteList } = ctx;
      ctx.noteNums = new Map(noteNums);
      ctx.noteList = [...noteList];
      try {
        // nor its overlays: the preview would step through slides the deck does not have
        const html = scoped(ctx, () => flow(children)).replace(/ data-jb-mode="[^"]*"(?: data-jb-ov="[^"]*")?/g, '');
        return `<div class="jb-skipped">${tag(`not in this build: ${what}`)}${html}</div>`;
      } finally {
        ctx.notTaken--;
        Object.assign(ctx, { equations, theorems, figures, noteCount, noteNums, noteList });
      }
    };
    const say = `@${name} ${v}`;
    return `<div class="jb-cond"${at}>${keepFirst ? flow(first) : skipped(first, say)}`
      + `${keepFirst ? skipped(second, `@else of ${say}`) : flow(second)}</div>`;
  }
  if (name === 'columns') {
    const centred = /^\[[^\]]*c[^\]]*\]/.test(args) ? ' jb-columns-c' : '';
    // a document's columns are paracol's, at the widths given scaled to fill the line; inside
    // another directive, or when a width is no fraction of it, the template's minipages, at
    // the widths given (side by side either way, since 0.6: no more beamerarticle stacking them)
    const ratios = ctx.doc && ctx.dirDepth === 1 ? columnRatios(node) : null;
    if (ratios) {
      let k = 0;
      for (const c of node.children) if (c.dir === 'column') c.ratio = ratios[k++];
    }
    return `<div class="jb-columns${centred}${ratios ? ' jb-paracol' : ''}"${at}>${flow(node.children)}</div>`;
  }
  if (name === 'column' || name === 'minipage') {
    // `{0.3\textwidth}` as LaTeX; anything else friendly: `0.3` and `30%` a fraction of the
    // line, `4cm` a length; either after a position, `[t]`, as LaTeX has it
    const a = args.replace(/^\[[^\]]*\]\s*/, '');
    const w = a.match(/^\{([^{}]*)\}/);
    const friendly = !w && a && !/^[[{<]/.test(a) ? relativeLength(a) ?? a : '';
    const len = node.ratio != null ? `${round(node.ratio * 100)}%` : columnWidth(cssLength(w ? w[1] : friendly, ctx), ctx);
    return `<div class="jb-column"${len ? ` data-jb-width="${escapeHtml(len)}"` : ''}${at}>${flow(node.children)}</div>`;
  }
  if (BLOCKS.has(name) || THEOREMS.has(name)) {
    let title = '';
    if (args.startsWith('{') || args.startsWith('[')) {
      const close = matchingBrace(args, 0);
      title = close > 0 ? latexInline(args.slice(1, close), ctx) : latexInline(args, ctx);
    } else if (args) title = inlineMd(args, ctx);
    if (THEOREMS.has(name)) {
      // (numbered on paper, every one but the proof on one counter, as the article
      // template's amsthm sets them; beamer numbers none on a slide)
      let label = name === 'proof' ? ctx.words.proof : name[0].toUpperCase() + name.slice(1);
      if (ctx.doc && name !== 'proof') label += ` ${++ctx.theorems}`;
      // (a proof's optional argument is its title, beamer's and amsthm's both: "Proof of X.")
      title = name === 'proof' ? `${title || escapeHtml(label)}.` : `${escapeHtml(label)}${title ? ` (${title})` : ''}`;
    }
    const qed = name === 'proof' ? '<span class="jb-qed" aria-label="end of proof">∎</span>' : '';
    const kind = THEOREMS.has(name) ? `jb-theorem jb-thm-${name}${UPRIGHT_THEOREMS.has(name) ? ' jb-thm-upright' : ''}`
      : name === 'block' ? 'jb-plainblock' : `jb-${name}`;
    return `<div class="jb-block ${kind}"${at}${overlay ? ovAt('uncover') : ''}>${title ? `<div class="jb-blocktitle">${title}${ovTag}</div>` : ovTag}`
      + `<div class="jb-blockbody">${flow(node.children)}${qed}</div></div>`;
  }
  // @note and its kin are macros, \note{…}: text on the line is where their argument begins,
  // and [options] are LaTeX's
  let children = node.children;
  let options = '';
  if (COMMAND_DIRECTIVES.has(name) && args) {
    if (args.startsWith('[')) options = args;
    else children = [{ md: args, n: node.n, code: false }, ...children];
  }
  // (in a document, a box titled Note in the text: there is no second screen; its options,
  // \note's, are dropped)
  if (name === 'note' && ctx.doc) {
    return `<div class="jb-block jb-docnote"${at}><div class="jb-blocktitle">Note</div><div class="jb-blockbody">${flow(children)}</div></div>`;
  }
  if (name === 'note') return `<div class="jb-note"${at}>${tag(`note${overlay}${options}`)}${flow(children)}</div>`;
  if (name === 'alert') {
    return `<div class="jb-alert"${at}${overlay ? ovAt('action') : ''}>${overlay || options ? tag(`${overlay}${options}`, !!overlay) : ''}${flow(children)}</div>`;
  }
  if (OVERLAYS.has(name)) {
    const dim = name.startsWith('invisible') ? ' jb-invisible' : '';
    const rest = name.endsWith('env') && args ? ` ${args}` : options;
    const ov = OV_MODES[name] ? ovAt(OV_MODES[name]) : '';
    return `<div class="jb-overlay${dim}"${at}${ov}>${tag(`${name}${overlay}${rest}`, !!ov)}${flow(children)}</div>`;
  }
  if (name === 'center' || name === 'flushleft' || name === 'flushright') {
    return `<div class="jb-${name}"${at}>${flow(node.children)}</div>`;
  }
  if (name === 'quote' || name === 'quotation' || name === 'verse') {
    return `<blockquote class="jb-quote"${at}>${flow(node.children)}</blockquote>`;
  }
  // @equation … @end equation and its kin hold LaTeX maths, not Markdown. `@align*` is read
  // as meant, unnumbered, and marked: jimbeamer takes the star for an argument and writes
  // \begin{align}{*}, rows numbered and a stray * in front.
  if (MATH_ENVS.has(name) && MATH_ENVS.has(`${name}*`) && /^\*(?![^\s])/.test(args)) {
    const note = `jimbeamer reads the * as an argument and writes \\begin{${name}}{*}: LaTeX numbers the rows and sets a stray *. `
      + `Write \\begin{${name}*} … \\end{${name}*} as raw LaTeX instead, or end each row with \\nonumber (jimbeamer#62)`;
    return mathEnvironment(`${name}*`, `${args.slice(1)}\n${directiveSource(node.children)}`, ctx, at, note);
  }
  if (MATH_ENVS.has(name)) return mathEnvironment(name, `${args}\n${directiveSource(node.children)}`, ctx, at);
  return `<div class="jb-env"${at}>${tag(`${name}${overlay}${args ? ` ${args}` : ''}`)}${flow(node.children)}</div>`;
}

/** What a directive's lines said, as written (for one whose contents are not Markdown). */
function directiveSource(children) {
  return children.map((c) => {
    if (c.md !== undefined) return c.md;
    if (c.macro !== undefined) return c.macro;
    if (c.math !== undefined) return c.math;
    if (c.raw !== undefined) return c.text;
    if (c.dir !== undefined) return `${directiveSource(c.children)}`;
    return '';
  }).join('\n');
}

// numbered as LaTeX numbers them: one number for the whole display (multline's on its last
// row), or one a row (amsmath's align, gather, flalign, alignat and LaTeX's eqnarray)
const NUMBERED_MATH = new Set(['equation', 'multline']);
const NUMBERED_ROWS = new Set(['align', 'gather', 'flalign', 'alignat', 'eqnarray']);
const NO_NUMBER = /\\(?:nonumber|notag)(?![A-Za-z])/;
const EQ_TAG = /\\tag(\*?)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/;

/**
 * A display-maths environment, its body the TeX between \begin and \end, numbered as on paper
 * (on the deck's or the document's one counter): a row with \nonumber or \notag gets no
 * number, one with \tag{x} gets (x) (\tag*{x}: x) and moves the counter on by nothing.
 */
function mathEnvironment(name, body, ctx, at = '', note = '') {
  const tip = `\\begin{${name}}${body}\\end{${name}}`;
  const title = note ? `${note}\n\n${tip}` : null;
  const err = note ? ' jb-error' : '';
  const open = (html, cls) => html.replace('<div class="jb-math jb-math-display"', `<div class="jb-math jb-math-display${cls}${err}"${at}`);
  if (NUMBERED_ROWS.has(name) || name === 'multline') {
    const rows = mathRows(body);
    const last = rows.length - 1;
    const tags = rows.map((r, i) => {
      const tag = r.match(EQ_TAG);
      if (tag) return tag[1] ? tag[2] : `(${tag[2]})`;
      if (NO_NUMBER.test(r) || (name === 'multline' && i < last)) return '';
      return `(${++ctx.equations})`;
    });
    const tex = `\\begin{${name}}${rows.map((r) => r.replace(EQ_TAG, '')).join('\\\\')}\\end{${name}}`;
    return open(mathHtml(tex, true, ctx, title ?? tip, tags), ' jb-numbered-rows');
  }
  const html = mathHtml(tip, true, ctx, title);
  if (!NUMBERED_MATH.has(name)) return open(html, '');
  const tag = body.match(EQ_TAG);
  if (!tag && NO_NUMBER.test(body)) return open(html, '');
  if (tag) {
    // (the tag in the number's place, not in the formula)
    const untagged = mathHtml(`\\begin{${name}}${body.replace(EQ_TAG, '')}\\end{${name}}`, true, ctx, title ?? tip);
    return open(untagged, ' jb-numbered').replace(/<\/div>$/, `<span class="jb-eqno">${escapeHtml(tag[1] ? tag[2] : `(${tag[2]})`)}</span></div>`);
  }
  return open(html, ' jb-numbered').replace(/<\/div>$/, `<span class="jb-eqno">(${++ctx.equations})</span></div>`);
}

/**
 * A maths environment's body split into its rows, at each `\\` outside braces and inner
 * environments (with what follows it, `*` and `[len]`, dropped); a last row that is empty (a
 * trailing `\\`) is no row, as texmath.js reads it.
 */
function mathRows(body) {
  const rows = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '%') {
      // a comment (kept in its row): its braces and \\ are none
      const e = body.indexOf('\n', i);
      i = e < 0 ? body.length : e;
    } else if (c === '\\') {
      // (past the name's braces, which would count again)
      const env = /^\\(begin|end)\{[^{}]*\}/.exec(body.slice(i, i + 64));
      if (env) { depth += env[1] === 'begin' ? 1 : -1; i += env[0].length - 1; continue; }
      if (body[i + 1] === '\\' && depth === 0) {
        rows.push(body.slice(from, i));
        let j = i + 2;
        if (body[j] === '*') j++;
        // amsmath takes [len] only right after it: a row may start with [x, y]
        const opt = body.slice(j).match(/^\[[^\]]*\]/);
        if (opt) j += opt[0].length;
        from = j;
        i = j - 1;
        continue;
      }
      i++;
    }
  }
  const tail = body.slice(from);
  if (tail.trim() || !rows.length) rows.push(tail);
  return rows;
}

// ---------------------------------------------------------------- raw LaTeX

/** The index of the bracket closing the one at s[i] ({ or [), or -1. */
function matchingBrace(s, i) {
  const open = s[i];
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === open) depth++;
    else if (c === close && --depth === 0) return j;
  }
  return -1;
}

/** `\begin{name}` … `\end{name}` (the whole text) as HTML. */
function rawEnvironment(name, text, ctx) {
  const head = text.match(/^\\begin\{[^}]*\}/);
  let body = text.slice(head ? head[0].length : 0);
  const end = body.lastIndexOf(`\\end{${name}}`);
  if (end >= 0) body = body.slice(0, end);
  if (ctx.depth > MAX_DEPTH) return latexCode(text);
  ctx.depth++;
  const scope = openScope(ctx);
  try {
    if (MATH_ENVS.has(name)) return mathEnvironment(name, body, ctx);
    if (VERBATIM_ENVS.has(name)) {
      if (name === 'minted') body = body.replace(/^(\[[^\]]*\])?\{[^}]*\}/, '');
      return `<pre class="jb-verbatim"><code>${escapeHtml(body.replace(/^\n/, '').replace(/\n[ \t]*$/, ''))}</code></pre>`;
    }
    if (TABLE_ENVS.has(name)) return table(name, body, ctx) || latexCode(text);
    if (name === 'itemize' || name === 'enumerate' || name === 'description') return latexList(name, body, ctx);
    if (name === 'center' || name === 'flushleft' || name === 'flushright') {
      return `<div class="jb-${name}">${latexBlock(body, ctx)}</div>`;
    }
    if (name === 'quote' || name === 'quotation') return `<blockquote class="jb-quote">${latexBlock(body, ctx)}</blockquote>`;
    if (name === 'block' || name === 'alertblock' || name === 'exampleblock' || THEOREMS.has(name)) {
      const t = body.match(/^\s*([{[])/);
      let title = '';
      if (t) {
        const at = body.indexOf(t[1]);
        const close = matchingBrace(body, at);
        if (close > 0) {
          title = latexInline(body.slice(at + 1, close), ctx);
          body = body.slice(close + 1);
        }
      }
      if (name === 'proof') title = `${title || escapeHtml(ctx.words.proof)}.`;
      else if (THEOREMS.has(name)) title = `${name[0].toUpperCase()}${name.slice(1)}${title ? ` (${title})` : ''}`;
      return `<div class="jb-block jb-${THEOREMS.has(name) ? 'theorem' : name}">${title ? `<div class="jb-blocktitle">${title}</div>` : ''}`
        + `<div class="jb-blockbody">${latexBlock(body, ctx)}</div></div>`;
    }
    if (name === 'columns') {
      // \column{w} …, or the environment form, \begin{column}{w} … \end{column}
      const cols = body.replace(/\\begin\{column\}/g, '\\column').replace(/\\end\{column\}/g, '').split(/\\column\b/).slice(1);
      if (!cols.length) return latexCode(text);
      return `<div class="jb-columns">${cols.map((c) => {
        const w = c.match(/^\s*(?:\[[^\]]*\]\s*)?\{([^{}]*)\}/); // \column[t]{width}
        const len = w ? columnWidth(cssLength(w[1], ctx), ctx) : '';
        return `<div class="jb-column"${len ? ` data-jb-width="${escapeHtml(len)}"` : ''}>${latexBlock(w ? c.slice(w[0].length) : c, ctx)}</div>`;
      }).join('')}</div>`;
    }
    return latexCode(text);
  } finally {
    ctx.depth--;
    closeScope(ctx, scope);
  }
}

/** LaTeX this page cannot draw: its source, set apart, coloured a little. */
function latexCode(text) {
  const html = escapeHtml(text).replace(/(\\[A-Za-z@]+\*?)|(%[^\n]*)/g, (m, mac, com) => (mac ? `<span class="pl-k">${mac}</span>` : `<span class="pl-c">${com}</span>`));
  return `<pre class="jb-latex" title="LaTeX: shown as it is written"><code>${html}</code></pre>`;
}

/** Raw LaTeX that is a run of paragraphs and environments. */
function latexBlock(text, ctx) {
  const out = [];
  let i = 0;
  const re = /\\begin\{([A-Za-z@*]+)\}/g;
  const para = (s) => {
    for (const p of s.split(/\n[ \t]*\n/)) if (p.trim()) out.push(`<p>${latexInline(p.trim(), ctx)}</p>`);
  };
  let m;
  while ((m = re.exec(text))) {
    const name = m[1];
    const open = `\\begin{${name}}`;
    const close = `\\end{${name}}`;
    let depth = 0;
    let j = m.index;
    let end = -1;
    while (j < text.length) {
      const o = text.indexOf(open, j);
      const c = text.indexOf(close, j);
      if (c < 0) break;
      if (o >= 0 && o < c) { depth++; j = o + open.length; continue; }
      depth--;
      j = c + close.length;
      if (depth === 0) { end = j; break; }
    }
    if (end < 0) break;
    para(text.slice(i, m.index));
    out.push(rawEnvironment(name, text.slice(m.index, end), ctx));
    i = end;
    re.lastIndex = end;
  }
  para(text.slice(i));
  return out.join('');
}

/** itemize / enumerate / description, from their \item s. */
function latexList(name, body, ctx) {
  const items = body.split(/\\item\b/).slice(1);
  const tagName = name === 'enumerate' ? 'ol' : name === 'description' ? 'dl' : 'ul';
  // an overlay for every item (`[<+->]`), or an item's own (`\item<2->`): uncovered on its slides
  const every = body.match(/^\s*\[\s*(<[^<>\n]*>)\s*\]/);
  const lis = items.map((it) => {
    let t = it.trim();
    let label = '';
    const own = t.match(/^<[^<>\n]*>/);
    if (own) t = t.slice(own[0].length).trim();
    const spec = own ? own[0] : every ? every[1] : '';
    const ov = spec ? ovData('uncover', spec) : '';
    const tagged = own ? `<span class="jb-ovtag">${escapeHtml(own[0])}</span> ` : '';
    if (t.startsWith('[')) {
      const c = matchingBrace(t, 0);
      if (c > 0) { label = latexInline(t.slice(1, c), ctx); t = t.slice(c + 1).trim(); }
    }
    if (name === 'description') {
      const pair = `<dt>${label}</dt><dd>${tagged}${latexBlock(t, ctx)}</dd>`;
      return ov ? `<div${ov}>${pair}</div>` : pair;
    }
    return `<li${label ? ' class="jb-labelled"' : ''}${ov}>${label ? `<span class="jb-itemlabel">${label}</span> ` : ''}${tagged}${latexBlock(t, ctx).replace(/^<p>([\s\S]*)<\/p>$/, '$1')}</li>`;
  });
  return `<${tagName} class="jb-list">${lis.join('')}</${tagName}>`;
}

/**
 * tabular & co. as a table: rows at \\, cells at &, \multicolumn spanning; aligned and ruled
 * as the column spec says (l c r, p{…} and X at the left; | a rule between columns), \hline a
 * rule above the row it precedes (or below the last), booktabs' \toprule, \midrule and
 * \bottomrule its heavier and lighter ones.
 */
function table(name, body, ctx) {
  let s = body;
  // the arguments: tabularx and tabular* take a width first; all take a column spec
  const arg = () => {
    const t = s.match(/^\s*(\[[^\]]*\])?\s*/);
    s = s.slice(t[0].length);
    if (s[0] !== '{') return null;
    const c = matchingBrace(s, 0);
    if (c < 0) return null;
    const a = s.slice(1, c);
    s = s.slice(c + 1);
    return a;
  };
  if (name === 'tabularx' || name === 'tabular*' || name === 'tabulary') arg();
  const spec = arg();
  if (spec == null) return '';
  const cols = columnSpec(spec);
  const RULE = /^\s*\\(hline|toprule|midrule|bottomrule|cline\{[^}]*\}|cmidrule(?:\([^)]*\))?\{[^}]*\}|addlinespace(?:\[[^\]]*\])?)/;
  const rows = [];
  let above = '';
  for (let row of splitTop(s, '\\\\')) {
    row = row.replace(/^\s*\[[^\]]*\]/, '');
    // the rules at the head of the row: above it
    let m;
    while ((m = row.match(RULE))) {
      const r = m[1].replace(/[{([].*$/, '');
      if (r === 'hline' || r === 'toprule' || r === 'midrule' || r === 'bottomrule') above = { hline: 'jb-hl', toprule: 'jb-top', midrule: 'jb-mid', bottomrule: 'jb-bot' }[r];
      row = row.slice(m[0].length);
    }
    row = row.replace(new RegExp(RULE.source.slice(4), 'g'), '');
    if (!row.trim()) continue;
    let k = 0;
    const cells = splitTop(row, '&').map((c) => {
      const mc = c.trim().match(/^\\multicolumn\{(\d+)\}\{([^{}]*)\}\{([\s\S]*)\}$/);
      const span = mc ? +mc[1] : 1;
      const col = mc ? columnSpec(mc[2])[0] || {} : cols[k] || {};
      const last = cols[k + span - 1] || {};
      const cls = [col.align && col.align !== 'l' ? `jb-al-${col.align}` : '', col.left ? 'jb-vl' : '', (mc ? col.right : last.right) ? 'jb-vr' : ''].filter(Boolean).join(' ');
      k += span;
      return `<td${mc ? ` colspan="${span}"` : ''}${cls ? ` class="${cls}"` : ''}>${latexInline((mc ? mc[3] : c).trim(), ctx)}</td>`;
    });
    rows.push([above, cells.join('')]);
    above = '';
  }
  // (a rule after the last row: below it)
  if (above && rows.length) rows[rows.length - 1].push(`${above}-below`);
  const html = rows.map(([a, cells, below]) => {
    const cls = [a, below].filter(Boolean).join(' ');
    return `<tr${cls ? ` class="${cls}"` : ''}>${cells}</tr>`;
  }).join('');
  return `<table class="jb-table jb-tabular"><tbody>${html}</tbody></table>`;
}

/**
 * A tabular's column spec as its columns: each one's alignment (l, c, r; p{}, m{}, b{} and X
 * are l) and whether a rule (|) stands before (left) or after (right, the last one's) it;
 * *{n}{…} repeated, @{…}, !{…}, >{…} and <{…} skipped.
 */
function columnSpec(spec) {
  const cols = [];
  let rule = false;
  let src = spec;
  for (let guard = 0; /\*\{\d+\}/.test(src) && guard < 8; guard++) {
    src = src.replace(/\*\{(\d+)\}\{([^{}]*)\}/g, (_, n, x) => x.repeat(Math.min(+n, 64)));
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '|') {
      if (cols.length && !rule) cols[cols.length - 1].right = true;
      rule = true;
      continue;
    }
    if ('@!><'.includes(c)) {
      const o = src.indexOf('{', i);
      const e = o >= 0 ? matchingBrace(src, o) : -1;
      if (e > 0) i = e;
      continue;
    }
    if ('lcrpmbXLCRJ'.includes(c)) {
      if ('pmb'.includes(c)) {
        const o = src.indexOf('{', i);
        const e = o >= 0 ? matchingBrace(src, o) : -1;
        if (e > 0) i = e;
      }
      // (a rule before a column but the first is the last one's after it)
      if (cols.length && rule) cols[cols.length - 1].right = true;
      cols.push({ align: 'cr'.includes(c) ? c : c === 'C' ? 'c' : c === 'R' ? 'r' : 'l', left: rule && !cols.length, right: false });
      rule = false;
    }
  }
  return cols;
}

/** `s` split at `sep` outside braces (and not escaped). */
function splitTop(s, sep) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && !s.startsWith(sep, i)) { i++; continue; }
    if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (depth === 0 && s.startsWith(sep, i)) {
      out.push(s.slice(from, i));
      i += sep.length - 1;
      from = i + 1;
    }
  }
  out.push(s.slice(from));
  return out;
}

// What the inline macros become: [open, close] around their (last) argument.
const COLOURS = { hlbl: 'blue', hlgr: 'green', hlrd: 'red', hlorg: 'orange', hlgrey: 'grey', hldgr: 'darkgreen', hlvio: 'violet' };
const FORMAT = {
  textbf: ['<strong>', '</strong>'], emph: ['<em>', '</em>'], textit: ['<em>', '</em>'], textsl: ['<em>', '</em>'],
  texttt: ['<code class="jb-tt">', '</code>'], underline: ['<u>', '</u>'], uline: ['<u>', '</u>'], sout: ['<del>', '</del>'],
  textsc: ['<span class="jb-sc">', '</span>'], textsf: ['<span>', '</span>'], textrm: ['<span>', '</span>'], textup: ['<span>', '</span>'],
  textnormal: ['<span>', '</span>'], mbox: ['<span>', '</span>'], hbox: ['<span>', '</span>'], text: ['<span>', '</span>'], makebox: ['<span>', '</span>'],
  alert: ['<span class="jb-alert">', '</span>'], structure: ['<span class="jb-structure">', '</span>'],
  textsuperscript: ['<sup>', '</sup>'], textsubscript: ['<sub>', '</sub>'],
  footnote: ['<span class="jb-footnote">', '</span>'],
  only: ['<span class="jb-ov">', '</span>'], uncover: ['<span class="jb-ov">', '</span>'], visible: ['<span class="jb-ov">', '</span>'],
  onslide: ['<span class="jb-ov">', '</span>'], invisible: ['<span class="jb-ov jb-invisible">', '</span>'], temporal: ['<span class="jb-ov">', '</span>'],
};
// Macros that define rather than typeset: nothing of them shows on a slide.
const SILENT = new Set(['newlength', 'newcommand', 'renewcommand', 'providecommand', 'newcounter', 'setcounter', 'addtocounter',
  'setbeamertemplate', 'setbeamercolor', 'setbeamerfont', 'setbeamersize', 'usetikzlibrary', 'usepackage', 'definecolor',
  'lstset', 'graphicspath', 'tikzset', 'pgfplotsset', 'newenvironment', 'renewenvironment', 'DeclareMathOperator']);
const SIZES = new Map([['tiny', 'tiny'], ['scriptsize', 'scriptsize'], ['footnotesize', 'footnotesize'], ['small', 'small'],
  ['normalsize', 'normal'], ['large', 'large'], ['Large', 'large2'], ['LARGE', 'large3'], ['huge', 'huge'], ['Huge', 'huge2']]);
const DECLARATIONS = {
  bfseries: FORMAT.textbf, bf: FORMAT.textbf, itshape: FORMAT.emph, it: FORMAT.emph, em: FORMAT.emph, slshape: FORMAT.emph,
  ttfamily: FORMAT.texttt, tt: FORMAT.texttt, scshape: FORMAT.textsc, sc: FORMAT.textsc, sffamily: FORMAT.textsf,
  rmfamily: FORMAT.textrm, normalfont: FORMAT.textrm, upshape: FORMAT.textup, centering: ['<span class="jb-centering">', '</span>'],
  raggedright: ['<span>', '</span>'], raggedleft: ['<span class="jb-raggedleft">', '</span>'],
};
const SYMBOLS = {
  ldots: '…', dots: '…', textellipsis: '…', LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2ε', quad: '\u2003', qquad: '\u2003\u2003',
  enspace: '\u2002', thinspace: '\u2009', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^', textless: '<',
  textgreater: '>', textbar: '|', textbraceleft: '{', textbraceright: '}', textunderscore: '_', textendash: '–', textemdash: '—',
  textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”', copyright: '©', textcopyright: '©',
  textregistered: '®', texttrademark: '™', S: '§', P: '¶', dag: '†', ddag: '‡', textdagger: '†', textbullet: '•', checkmark: '✓',
  ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  textdegree: '°', pounds: '£', euro: '€', EUR: '€', textrightarrow: '→', textleftarrow: '←', noindent: '', relax: '', par: '\n\n',
  indent: '', protect: '', nobreak: '',
  today: 'today', xspace: '', ignorespaces: '', leavevmode: '', strut: '', null: '', clearpage: '', newpage: '',
};
const ACCENTS = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304', '.': '\u0307',
  v: '\u030C', u: '\u0306', H: '\u030B', c: '\u0327', k: '\u0328', r: '\u030A', d: '\u0323', b: '\u0331' };
const NAMED_COLOURS = {
  red: 'red', blue: 'blue', green: 'green', olive: 'green', orange: 'orange', Orange: 'orange', violet: 'violet', purple: 'violet',
  magenta: 'violet', gray: 'grey', grey: 'grey', black: '', darkgray: 'grey', teal: 'green', cyan: 'blue', brown: 'orange',
};

/** The HTML that a macro `name` puts around its argument, for a span's class or ==highlight==. */
function macroTags(name, ctx) {
  if (ctx.macros.has(name)) {
    // the deck's own: what it makes of a mark, split there (when the mark is text, once)
    const html = latexInline(`\\${name}{}`, ctx);
    const k = html.indexOf('');
    const open = html.slice(0, k);
    if (k >= 0 && html.indexOf('', k + 1) < 0 && open.lastIndexOf('<') <= open.lastIndexOf('>') && !/<math\b/.test(open)) {
      return [open, html.slice(k + 1)];
    }
  }
  if (COLOURS[name]) return [`<span class="jb-hl jb-c-${COLOURS[name]}">`, '</span>'];
  if (ctx.doc && SLIDE_ONLY_COMMANDS.has(name) && FORMAT[name]) {
    // jimbeamer writes these out as they are (it refuses only what is written as LaTeX), and
    // the article template does not define them
    const why = `\\${name} is beamer's, and a document does not define it: jimbeamer writes it out, and LaTeX stops at it (Undefined control sequence)`;
    return [`<span class="jb-error" title="${escapeHtml(why)}">${FORMAT[name][0]}`, `${FORMAT[name][1]}</span>`];
  }
  if (FORMAT[name]) return FORMAT[name];
  if (SIZES.has(name)) return [`<span class="jb-size-${SIZES.get(name)}">`, '</span>'];
  return [`<code class="jb-tex">\\${escapeHtml(name)}{</code>`, '<code class="jb-tex">}</code>'];
}

// ---------------------------------------------------------------- the deck's own macros

/**
 * LaTeX with the deck's macros expanded (texmacros.js), and the definitions in it made: for
 * the rest of the frame (of the document, outside an environment), as LaTeX has it.
 */
function expandText(s, ctx) {
  if (!hasMacros(s, ctx.macros)) return s;
  return expandMacros(s, ctx.macros, { strict: true, preamble: false, globals: ctx.macroGlobals, hashes: !ctx.fragile });
}

/** A macro's error (texmacros.js's marker), shown where the macro was. */
function macroError(message) {
  return `<span class="jb-error" title="${escapeHtml(message)}">${escapeHtml(message)}</span>`;
}

const DEFINITION_LINE = /^[ \t]*\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|[gex]?def|let)(?![A-Za-z])/;
// jimbeamer's bracketed span, `[text]{attributes}` (its Span), unless the brackets are a
// macro's optional argument (its RawLatexInline, read first)
const JB_SPAN = /(\\[A-Za-z@]+\*?)?\[((?:[^[\]]|\\.)+)\]\{([^{}\n]*)\}/g;

/**
 * The last of the lines from k that hold nothing but definitions (and a comment), the first
 * line starting one: a definition may go on over a few lines (12 at most, none blank), while a
 * brace is open; or -1.
 */
function definitionLines(lines, k) {
  let text = '';
  const ends = [];
  for (let j = k; j < lines.length && j - k < 12 && (j === k || lines[j].t.trim()); j++) {
    text += (j > k ? '\n' : '') + lines[j].t;
    ends.push(text.length);
  }
  let i = 0;
  for (;;) {
    while (text[i] === ' ' || text[i] === '\t') i++;
    const e = definitionEnd(text, i);
    if (e < 0) return -1;
    i = e;
    while (text[i] === ' ' || text[i] === '\t') i++;
    if (text[i] === '%') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
    }
    // the line ends with a definition: so do the definitions
    if (i >= text.length || text[i] === '\n') return k + ends.findIndex((x) => x >= i);
  }
}

/**
 * Where a use of the deck's macro `m` (its name ending at j) ends in Markdown's text: its
 * arguments as TeX reads them, a {group} or one token each (perhaps on the next line); with
 * none, the spaces after it, which a control word swallows.
 */
function ownMacroEnd(text, j, m) {
  const blank = (k) => { while (text[k] === ' ' || text[k] === '\t') k++; return k; };
  let n = Math.max(0, Math.min(9, m.nargs | 0));
  // (one that ends in \xspace leaves them: \xspace looks at what follows)
  if (!n) return /\\xspace\s*$/.test(m.body ?? '') ? j : blank(j);
  const space = (k) => {
    k = blank(k);
    return text[k] === '\n' ? blank(k + 1) : k;
  };
  if (m.default != null) {
    const k = space(j);
    if (text[k] === '[') {
      const e = text.indexOf(']', k);
      if (e > 0 && e - k < 4000 && !/\n[ \t]*\n/.test(text.slice(k, e))) j = e + 1;
    }
    n--;
  }
  for (; n > 0; n--) {
    const k = space(j);
    if (text[k] === '{') {
      let level = 0;
      let e = -1;
      for (let x = k; x < text.length && x - k < 4000; x++) {
        if (text[x] === '\\') { x++; continue; }
        if (text[x] === '{') level++;
        else if (text[x] === '}' && --level === 0) { e = x; break; }
      }
      if (e < 0) break;
      j = e + 1;
    } else if (text[k] === '\\') {
      const c = /^\\(?:[A-Za-z@]+|[\s\S])/.exec(text.slice(k, k + 64));
      if (!c) break; // a backslash last in the text, as while typing \foo\bar
      j = k + c[0].length;
    } else if (k < text.length && !/[\s{}]/.test(text[k])) {
      j = k + String.fromCodePoint(text.codePointAt(k)).length;
    } else break;
  }
  return j;
}

/**
 * Lines of definitions (\newcommand …): made, and nothing shown, as on paper; only what
 * LaTeX would stop at, marked. As jimbeamer writes the line: a bracketed span in it (the
 * `[2]{(#1, #2)}` of a \newcommand whose body has no braces) loses its brackets and braces,
 * and in a frame that is not fragile a `#` is to be written `##`.
 */
function defineLines(text, ctx) {
  const notes = [];
  const written = text.replace(JB_SPAN, (all, mac, inner, attrs) => {
    if (mac) return all;
    const classes = [...attrs.matchAll(/\.([A-Za-z@][-\w@]*)/g)].map((x) => x[1]);
    return classes.reduceRight((t, c) => `\\${c}{${t}}`, inner);
  });
  if (written !== text) {
    notes.push(`jimbeamer reads [text]{…} as a bracketed span, so LaTeX gets ${written.trim()}: give the body a brace, or define the macro in a @preamble block`);
  }
  if (!ctx.fragile && /(?:^|[^#])#[1-9]/.test(written)) {
    notes.push('in a frame that is not fragile LaTeX stops at #1 (Illegal parameter number): write ##1, make the frame {.fragile}, or define the macro in a @preamble block');
  }
  const out = expandMacros(written, ctx.macros, { strict: true, preamble: false, globals: ctx.macroGlobals, hashes: !ctx.fragile });
  for (const m of out.matchAll(/\uE002([^\uE003]*)\uE003?/g)) notes.push(m[1]);
  const html = notes.map(macroError).join(' ');
  return { html, block: html ? `<div class="jb-latexline">${html}</div>` : '', silent: !html };
}

/**
 * Inline LaTeX as HTML: text, groups, maths, the macros above (an unknown one as its source,
 * set apart), accents, ties, dashes and TeX quotes.
 */
function latexInline(src, ctx) {
  if (ctx.depth > MAX_DEPTH) return escapeHtml(src);
  ctx.depth++;
  try {
    const s = expandText(String(src), ctx);
    return hfillLines(latexRun(s, 0, s.length, ctx));
  } finally {
    ctx.depth--;
  }
}

/** latexRun on a group inside the text (its braces left out): as text, nested too deep. */
function innerRun(s, from, to, ctx, seek) {
  if (ctx.depth > MAX_DEPTH) return escapeHtml(s.slice(from, to));
  ctx.depth++;
  try {
    return latexRun(s, from, to, ctx, seek);
  } finally {
    ctx.depth--;
  }
}

/**
 * seek(str, i): where str next is in s from i on, or -1. latexRun reads s from left to right,
 * groups and all, so a search found ahead serves until it is passed: one that finds nothing
 * (an unclosed `\(`, a `%` on the last line) is not made again from each later place.
 * seek.close(i): matchingBrace(s, i), every brace's (or bracket's) found in one pass, so that
 * a run of unclosed ones is not searched to the end from each.
 */
function seeker(s) {
  const found = new Map();
  const pairs = {};
  const seek = (str, i) => {
    const f = found.get(str);
    if (f && f.from <= i && (f.at < 0 || f.at >= i)) return f.at;
    const at = s.indexOf(str, i);
    found.set(str, { from: i, at });
    return at;
  };
  seek.close = (i) => {
    const open = s[i];
    let m = pairs[open];
    if (!m) {
      m = pairs[open] = new Map();
      const close = open === '[' ? ']' : '}';
      const stack = [];
      for (let j = 0; j < s.length; j++) {
        const c = s[j];
        if (c === '\\') j++;
        else if (c === open) stack.push(j);
        else if (c === close && stack.length) m.set(stack.pop(), j);
      }
      for (const j of stack) m.set(j, -1);
    }
    // (one the pass took for escaped, after an odd run of backslashes: searched for)
    return m.get(i) ?? matchingBrace(s, i);
  };
  return seek;
}

function latexRun(s, from, to, ctx, seek = seeker(s)) {
  let out = '';
  let i = from;
  let text = '';
  const flush = () => { out += escapeHtml(text).replace(/\n\n+/g, '<br>').replace(/\n/g, ' '); text = ''; };
  const group = (j) => {
    // the argument at s[j]: a {group}, or a single character / macro
    while (j < to && /\s/.test(s[j])) j++;
    if (s[j] === '{') {
      const c = seek.close(j);
      if (c > 0 && c < to) return [j + 1, c, c + 1];
      return null;
    }
    if (s[j] === '\\') {
      const m = s.slice(j, to).match(/^\\(?:[A-Za-z@]+|.)/);
      return m ? [j, j + m[0].length, j + m[0].length] : null;
    }
    return j < to ? [j, j + 1, j + 1] : null;
  };
  while (i < to) {
    const c = s[i];
    if (c === '\\') {
      const m = s.slice(i, Math.min(to, i + 64)).match(/^\\([A-Za-z@]+)(\*?)|^\\(.)/);
      if (!m) { text += c; i++; continue; }
      if (m[3] !== undefined) {
        const d = m[3];
        if (ACCENTS[d] !== undefined && /["'`^~=.]/.test(d)) {
          const g = group(i + 2);
          if (g) { text += (s.slice(g[0], g[1]) + ACCENTS[d]).normalize('NFC'); i = g[2]; continue; }
        }
        if (d === '\\') {
          // a line break; \\[len] with more space under the line (a block breaks it too)
          flush();
          i += 2;
          const o = s.slice(i, to).match(/^\*?\s*\[([^\]]*)\]/);
          const g = o && readGlue(o[1], 0, ctx, 'v');
          if (o) i += o[0].length;
          if (g && g.len && !o[1].slice(g.end).trim()) out += `<span class="jb-vspace" data-jb-vspace="${g.len}"></span>`;
          else out += '<br>';
          continue;
        }
        if (d === '(' || d === '[') {
          const e = seek(d === '(' ? '\\)' : '\\]', i + 2);
          if (e > 0 && e < to) {
            flush();
            out += mathHtml(s.slice(i + 2, e), d === '[', ctx);
            i = e + 2;
            continue;
          }
        }
        text += { ',': '\u2009', ' ': ' ', ';': '\u2005', ':': '\u2005', '!': '', '-': '\u00AD', '@': '', '/': '' }[d] ?? d;
        i += 2;
        continue;
      }
      const name = m[1];
      let j = i + m[0].length;
      if (ACCENTS[name] !== undefined && name.length === 1) {
        const g = group(j);
        if (g) { text += (s.slice(g[0], g[1]) + ACCENTS[name]).normalize('NFC'); i = g[2]; continue; }
      }
      if (name === 'xspace') {
        // a space, unless punctuation (or nothing) follows
        if (j < to && !/^(?:[\s,.'’/?;:!~\-)\]}]|\\[ /]|\\footnote)/.test(s.slice(j, j + 10))) text += ' ';
        i = j;
        continue;
      }
      if (Object.hasOwn(SYMBOLS, name) && (s[j] !== '{' || s.startsWith('{}', j))) {
        text += SYMBOLS[name];
        i = j;
        // as in TeX, a control word takes the spaces after it (hence \LaTeX{})
        if (s.startsWith('{}', i)) i += 2;
        else while (i < to && s[i] === ' ') i++;
        continue;
      }
      if (PAUSE_NAMES.has(name)) {
        flush();
        if (!ctx.doc) out += `<span class="jb-pause-mark"${ovData('pause')} title="the next overlay starts here">pause</span>`;
        i = j;
        continue;
      }
      if (SIZES.has(name) || Object.hasOwn(DECLARATIONS, name)) {
        // a declaration: the rest of the group
        flush();
        while (j < to && s[j] === ' ') j++;
        const [o, e] = SIZES.has(name) ? [`<span class="jb-size-${SIZES.get(name)}">`, '</span>'] : DECLARATIONS[name];
        out += o + innerRun(s, j, to, ctx, seek) + e;
        return out;
      }
      // overlay and optional argument
      let overlay = '';
      const ov = s.slice(j, to).match(/^<[^>\n]*>/);
      if (ov) { overlay = ov[0]; j += ov[0].length; }
      let optArg = null;
      if (s[j] === '[') {
        const c = seek.close(j);
        if (c > 0 && c < to) { optArg = s.slice(j + 1, c); j = c + 1; }
      }
      if (name === 'url' || name === 'href' || name === 'hyperlink' || name === 'nolinkurl') {
        const g1 = group(j);
        if (g1) {
          const target = s.slice(g1[0], g1[1]);
          let label = escapeHtml(target);
          let end = g1[2];
          if (name !== 'url' && name !== 'nolinkurl') {
            const g2 = group(end);
            if (g2) { label = innerRun(s, g2[0], g2[1], ctx, seek); end = g2[2]; }
          }
          flush();
          out += link(name === 'hyperlink' ? `#${target}` : target, label, ctx);
          i = end;
          continue;
        }
      }
      if (name === 'includegraphics') {
        const g = group(j);
        if (g) {
          flush();
          out += graphic(s.slice(g[0], g[1]), optArg || '', ctx);
          i = g[2];
          continue;
        }
      }
      if (name === 'textcolor' || name === 'color' || name === 'colorbox') {
        const g1 = group(j);
        const g2 = g1 && name !== 'color' ? group(g1[2]) : null;
        if (g1 && (g2 || name === 'color')) {
          const col = NAMED_COLOURS[s.slice(g1[0], g1[1]).trim().replace(/!.*/, '')] ?? 'other';
          const cls = name === 'colorbox' ? 'jb-colorbox' : `jb-hl jb-c-${col || 'ink'}`;
          flush();
          if (name === 'color') {
            out += `<span class="${cls}">${innerRun(s, g1[2], to, ctx, seek)}</span>`;
            return out;
          }
          out += `<span class="${cls}"${overlay ? ovData('action', overlay) : ''}>${innerRun(s, g2[0], g2[1], ctx, seek)}</span>`;
          i = g2[2];
          continue;
        }
      }
      if (name === 'cite') {
        const g = group(j);
        if (g) {
          flush();
          out += `<span class="jb-cite">[${escapeHtml(s.slice(g[0], g[1]))}${optArg ? `, ${latexInline(optArg, ctx)}` : ''}]</span>`;
          i = g[2];
          continue;
        }
      }
      if (SILENT.has(name)) {
        // definitions: nothing on the slide
        let k = j;
        for (let n = 0; n < 4; n++) {
          while (s[k] === ' ') k++;
          if (s[k] !== '{' && s[k] !== '[') break;
          const c = seek.close(k);
          if (c < 0 || c >= to) break;
          k = c + 1;
        }
        flush();
        i = k;
        continue;
      }
      if (name === 'label' || name === 'setlength' || name === 'addtolength') {
        // nothing to show: an anchor, or a length set
        let g = group(j);
        if (g && s[j] === '{') {
          if (name !== 'label') { const g2 = group(g[2]); if (g2) g = g2; }
          flush();
          i = g[2];
          continue;
        }
      }
      if (name === 'phantom' || name === 'hphantom' || name === 'vphantom') {
        // room for what it holds, nothing shown (phantom: its height alone)
        const g = group(j);
        if (g) {
          flush();
          out += `<span class="jb-${name}" aria-hidden="true">${innerRun(s, g[0], g[1], ctx, seek)}</span>`;
          i = g[2];
          continue;
        }
      }
      if (name === 'rule') {
        // \rule[raise]{width}{height}: a box of ink
        const g1 = group(j);
        const g2 = g1 && s[j + s.slice(j).search(/\S/)] === '{' && group(g1[2]);
        const w = g1 && readGlue(s.slice(g1[0], g1[1]), 0, ctx, 'h');
        const h = g2 && readGlue(s.slice(g2[0], g2[1]), 0, ctx, 'v');
        if (w && h && w.len && h.len && !/^-/.test(w.len) && !/^-/.test(h.len)) {
          flush();
          out += `<span class="jb-rule" data-jb-width="${w.len}" data-jb-height="${h.len}"></span>`;
          i = g2[2];
          continue;
        }
      }
      if (SPACE_MACROS.has(name)) {
        const r = spaceMacro(name, s, j, to, ctx);
        if (r) {
          flush();
          out += r.html;
          i = r.end;
          // (a control word takes the spaces after it)
          if (r.end === j) while (i < to && s[i] === ' ') i++;
          continue;
        }
      }
      // \alt<…>{a}{b}, \temporal<…>{a}{b}{c}: shown all at once as before (\alt as its LaTeX,
      // \temporal's arguments one after the other), and, stepped through, as their branches
      const branches = name === 'alt' ? 2 : name === 'temporal' ? 3 : 0;
      if (branches && overlay && !ctx.doc) {
        const gs = [];
        for (let k = j, b = 0; b < branches; b++) {
          const g = group(k);
          if (!g) break;
          gs.push(g);
          k = g[2];
        }
        if (gs.length === branches) {
          flush();
          const end = gs[branches - 1][2];
          const parts = gs.map((g) => innerRun(s, g[0], g[1], ctx, seek));
          const all = name === 'alt' ? `<code class="jb-tex" title="LaTeX this page does not draw">${escapeHtml(s.slice(i, end))}</code>`
            : `<span class="jb-ovtag">${escapeHtml(overlay)}</span><span class="jb-ov">${parts[0]}</span>${parts[1]}${parts[2]}`;
          out += `<span class="jb-allonly">${all}</span><span class="jb-steponly"${ovData(name, overlay)}>${parts.map((h) => `<span>${h}</span>`).join('')}</span>`;
          i = end;
          continue;
        }
      }
      const fmt = Object.hasOwn(COLOURS, name) ? macroTags(name, ctx) : FORMAT[name];
      if (fmt) {
        const g = group(j);
        if (g) {
          flush();
          const tagged = overlay ? `<span class="jb-ovtag">${escapeHtml(overlay)}</span>` : '';
          // (an overlay on \textbf and its kin: formatted on its slides only)
          const mode = OV_MODES[name] ?? (overlay && name !== 'temporal' ? 'action' : '');
          const open = mode ? fmt[0].replace(/^<[a-z]+/, (t) => t + ovData(mode, overlay)) : fmt[0];
          out += tagged + open + innerRun(s, g[0], g[1], ctx, seek) + fmt[1];
          i = g[2];
          continue;
        }
      }
      // not known: as written, arguments and all
      const e = Math.min(Math.max(macroEnd(s, i, BRACED_Y), i + m[0].length), to);
      flush();
      // (\onslide<…> with no argument: what follows is uncovered on its slides)
      const sw = name === 'onslide' && !ctx.doc ? ovData('switch', overlay) : '';
      out += `<code class="jb-tex"${sw} title="LaTeX this page does not draw">${escapeHtml(s.slice(i, e))}</code>`;
      i = e;
      continue;
    }
    if (c === '{') {
      const e = seek.close(i);
      if (e > 0 && e < to) {
        flush();
        out += innerRun(s, i + 1, e, ctx, seek);
        i = e + 1;
        continue;
      }
      i++;
      continue;
    }
    if (c === '}') { i++; continue; }
    if (c === ERR_OPEN) {
      const e = s.indexOf(ERR_CLOSE, i);
      const end = e < 0 || e > to ? to : e;
      flush();
      out += macroError(s.slice(i + 1, end));
      i = Math.min(to, end + 1);
      continue;
    }
    if (c === '$') {
      const two = s[i + 1] === '$';
      const e = s.indexOf(two ? '$$' : '$', i + (two ? 2 : 1));
      if (e > 0 && e < to) {
        flush();
        out += mathHtml(s.slice(i + (two ? 2 : 1), e), two, ctx);
        i = e + (two ? 2 : 1);
        continue;
      }
    }
    if (c === '%') {
      const e = seek('\n', i);
      i = e < 0 || e > to ? to : e + 1;
      continue;
    }
    if (c === '~') { text += '\u00A0'; i++; continue; }
    if (c === '-' && s[i + 1] === '-') {
      const three = s[i + 2] === '-';
      text += three ? '—' : '–';
      i += three ? 3 : 2;
      continue;
    }
    if (c === '`' && s[i + 1] === '`') { text += '“'; i += 2; continue; }
    if (c === "'" && s[i + 1] === "'") { text += '”'; i += 2; continue; }
    if (c === '`') { text += '‘'; i++; continue; }
    if (c === "'") { text += '’'; i++; continue; }
    text += c;
    i++;
  }
  flush();
  return out;
}

/** A link from LaTeX (\url, \href, \hyperlink): safe URLs only, relative ones resolved. */
function link(url, label, ctx) {
  const href = url.startsWith('#') ? url : ctx.opts.resolveLink ? ctx.opts.resolveLink(url) : url;
  if (!safeUrl(href)) return label;
  return `<a href="${escapeHtml(href)}">${label}</a>`;
}

/** \includegraphics[width=…]{path}. */
function graphic(path, opt, ctx) {
  const p = path.trim();
  if (!safeUrl(p, true)) return escapeHtml(p);
  const r = ctx.opts.resolveImage ? ctx.opts.resolveImage(p) : { src: p };
  if (!safeUrl(r.src, true)) return escapeHtml(p);
  let attrs = '';
  for (const m of opt.matchAll(/(width|height)\s*=\s*([^,]+)/g)) {
    const len = cssLength(m[2], ctx, m[1] === 'width' ? 'w' : 'h');
    if (len) attrs += ` data-jb-${m[1]}="${escapeHtml(len)}"`;
  }
  return `<img src="${escapeHtml(r.src)}" alt="${escapeHtml(p)}"${r.path ? ` data-path="${escapeHtml(r.path)}"` : ''}${attrs}>`;
}

// ---------------------------------------------------------------- maths

/**
 * Maths as MathML (texmath.js), the source in the tooltip; the deck's macros expanded, and
 * those the formula defines its own (a formula is a group in LaTeX).
 */
function mathHtml(tex, display, ctx, title = null, rowTags = null) {
  const t = String(tex).trim();
  const tip = escapeHtml(title ?? (display ? t : `$${t}$`)).replace(/[\uE002\uE003]/g, '');
  const math = texToMathML(t, { display, macros: ctx.macros, scoped: true, strict: true, preamble: false, rowTags });
  return display
    ? `<div class="jb-math jb-math-display" title="${tip}">${math}</div>`
    : `<span class="jb-math" title="${tip}">${math}</span>`;
}
