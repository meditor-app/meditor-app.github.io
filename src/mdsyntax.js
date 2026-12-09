// Light Markdown highlighting for the source panel: which parts of each line are markup —
// heading, list and quote markers, emphasis, code, links, HTML, front matter.
//
// Line by line, carrying a small state from one line to the next (inside a fenced block,
// front matter or an HTML comment; whether the line above was paragraph text; the list items
// it is in, where a fence may be indented more), so that the
// page re-tokenizes only the lines an edit touched and the few after it whose state
// changed. A line also looks at the next one, for setext headings (text over === or ---).
//
// The code in a fenced block is coloured by highlight.js, in the language its info string
// names, the code's own state carried in the fence's (a block comment opened in it goes on).
// syntaxFor gives the same interface for any other file: the code tokenizer of its language.
//
// A jimbeamer deck (Markdown for Beamer slides, see filetypes.js isDeck) is Markdown with more:
// JIMBEAMER is the same tokenizer with `jb` set in its state, which also colours what
// jimbeamer's vim syntax file does (vim/syntax/jimbeamer.vim): the deck's and a slide's own
// metadata blocks (`---` … `---` at the top, `===` … `---`), a heading's attribute list
// (`{.fragile #id key=val}`), `@directive`s and `@end`, `@preamble` blocks, raw LaTeX — macros,
// `\begin{env}` … `\end{env}`, maths in its four spellings — `\pausex`, `==highlight==` and
// its green and red `=+=x==`, `=-=x==` (and levels, `=++=x==`, `===x==`), `[span]{.class}`, an
// image's `{width=…}`, footnotes (`[^label]`, `[^label]:`), lettered list markers (`(a)`,
// `ii)`) and `%` comment lines; a single `~` is a tie there, not strikethrough. Its regions (an environment,
// display maths, a metadata block) are carried in the state like a fence, and end, as in vim,
// at a heading or a fence too, so that one left open cannot run to the end of the deck.
//
// It only ever colours: the layer it feeds lies exactly under the textarea's own
// (transparent) text, so nothing here may change the width of a character.

import { tokenizeCode, languageOf, CODE_START } from './highlight.js';
import { macroEnd } from './texmacros.js';

/**
 * @typedef {{first: boolean, fence: string, fq: boolean, front: boolean, comment: boolean, para: boolean,
 *   list: number[], lq: number, lang: string, inner: string}} LineState  list: the content
 *   columns of the list items the line may be in, outermost first (never changed in place);
 *   lq: how many quotes they are in; lang: the language of the fenced block the line is in
 *   ('' when unknown), inner: the state of its code (highlight.js)
 * @typedef {[number, number, string]} Token  [from, to, classes] within the line
 */

/** Lines longer than this are not coloured (but still marked when in a code block). */
export const LONG_LINE = 5000;

/** The state before the first line. */
export const START = Object.freeze({
  first: true, fence: '', fq: false, front: false, comment: false, para: false, list: Object.freeze([]), lq: 0, lang: '', inner: '',
});

/** Two states that tokenize the following lines alike compare equal by this. */
export const stateKey = (s) => `${+s.first}${s.fence}|${+s.fq}${+s.front}${+s.comment}${+s.para}${s.list.join(',')}>${s.lq}|${s.lang}\u0000${s.inner}`;

/**
 * The state before a jimbeamer deck's first line: Markdown's, with `jb` (the deck's own
 * constructs are coloured), `jr` the deck region the line is in ('' none, 'meta' a slide's
 * metadata, 'pre' a @preamble, 'env' / 'venv' a LaTeX environment (verbatim), 'dmath' $$
 * maths, 'bmath' \[ maths) and `jenv` the environment's name.
 */
export const DECK_START = Object.freeze({ ...START, jb: true, jr: '', jenv: '' });
const deckKey = (s) => `${stateKey(s)}|${s.jr}|${s.jenv}`;

/** The language of a fence's info string (` ```js title="x"`, ` ```{.python}`), or ''. */
function fenceLanguage(info) {
  const m = info.trim().match(/^\{?\.?([\w+#.-]+)/);
  return (m && languageOf(m[1])) || '';
}

const RE = {
  front: /^---[ \t]*$/,
  frontEnd: /^(---|\.\.\.)[ \t]*$/,
  quote: /^(?: {0,3}>[ \t]?)+/,
  fence: /^([ \t]*)(`{3,}|~{3,})(.*)$/,
  atx: /^( {0,3})(#{1,6})(?=[ \t]|$)/,
  atxClose: /[ \t]+#+[ \t]*$/,
  setext: /^ {0,3}(=+|-+)[ \t]*$/,
  hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
  list: /^([ \t]*)([-*+]|\d{1,9}[.)])(?=[ \t]|$)/,
  task: /^([ \t]+)(\[[ xX]\])(?=[ \t]|$)/,
  def: /^( {0,3})(\[[^\]]+\]:)([ \t]*)(\S*)/,
  table: /^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*:?-*:?[ \t]*$/,
  // jimbeamer: its ordered lists also count in letters and roman numerals, with a parenthesis
  jbList: /^([ \t]*)([-*+]|\d{1,9}[.)]|\((?:\d{1,9}|[A-Za-z]|[ivxlcdm]{2,}|[IVXLCDM]{2,})\)|(?:[A-Za-z]|[ivxlcdm]{2,}|[IVXLCDM]{2,})\))(?=[ \t]|$)/,
  jbAttrs: /\{((?:\s*[.#][-\w]+|\s*[-\w]+=[^{}\s]+)+)\s*\}[ \t]*$/,
  jbHeading: /^\s*#{1,6}(?:[ \t]|$)/,
  jbFenceLine: /^\s*(?:`{3,}[^`]*|~{3,}.*)$/,
  jbDirective: /^([ \t]*)(@[A-Za-z][-\w]*)(.*)$/,
  jbEnd: /^[ \t]*@end(?:[ \t]+[A-Za-z][-\w]*)?[ \t]*$/,
  jbPreamble: /^[ \t]*@preamble[ \t]*$/,
  jbBegin: /^([ \t]*)\\begin\{([A-Za-z@*]+)\}/,
  jbMetaKey: /^([ \t]*)([A-Za-z][-\w]*)(?=[ \t]*:)/,
};

// The keys a slide's own metadata block understands (jimbeamer's SLIDE_METADATA_KEYS).
const SLIDE_KEYS = new Set(['title', 'label', 'options', 'itemsep', 'part', 'section', 'subsection', 'if', 'ifnot']);
// LaTeX environments whose contents are taken literally: only their \end closes them.
const VERBATIM_ENVS = new Set(['lstlisting', 'verbatim', 'Verbatim', 'alltt', 'minted', 'semiverbatim', 'comment']);
// A LaTeX macro call, as vim's jimbeamerLatexMacro: \name, \name*, [opt], {args} (unnested);
// and an overlay, \only<2->{…}: where /\\[A-Za-z@]+\*?(?:<[^>\n]*>)?(?:\[[^\]\n]*\])?(?:\{[^{}]*\})*/y
// ends, which macroEnd(line, i, GROUP) finds in linear time over a line
const GROUP = /\{[^{}]*\}/y;
const PAUSE = /^\\(?:pausex|xpause|pause)(?![A-Za-z@])/;
// ==x==, =+=x== (green), =-=x== (red); a repeated sign is a higher level, and the plain one's
// sign is '=' (===x==); not against a space, and a line of nothing but '=' is never one
const HIGHLIGHT = /=(\++|-+|=*)=(?![=\s])((?:[^=]|=(?!=))+?)(?<!\s)==(?!=)/y;
const FOOT_DEF = /^ {0,3}(\[\^[^\]\s]+\]:)/;

/** The tokens of a line of a metadata block (YAML): keys, strings, comments. */
function metaLine(line, slide) {
  const out = [];
  const len = line.length;
  if (/^[ \t]*(?:%|#|<!--.*-->[ \t]*$)/.test(line)) return len ? [[0, len, 'pl-c']] : [];
  let i = 0;
  const k = line.match(RE.jbMetaKey);
  if (k) {
    const a = k[1].length;
    i = a + k[2].length;
    out.push([a, i, slide && SLIDE_KEYS.has(k[2]) ? 'pl-k' : 'pl-c1']);
  }
  let plain = i;
  const flush = (j) => { if (j > plain) out.push([plain, j, 'fm']); };
  while (i < len) {
    const c = line[i];
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < len && line[j] !== c) j += line[j] === '\\' && c === '"' ? 2 : 1;
      if (j < len) {
        flush(i);
        out.push([i, j + 1, 'pl-s']);
        i = plain = j + 1;
        continue;
      }
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      flush(i);
      out.push([i, len, 'pl-c']);
      return out;
    }
    i++;
  }
  flush(len);
  return out;
}

/** The tokens of raw LaTeX in line[from, to): macros, maths, a % comment; the rest `base`. */
function latexTokens(line, from, to, base, out) {
  let plain = from;
  const flush = (j) => { if (base && j > plain) out.push([plain, j, base]); };
  let i = from;
  while (i < to) {
    const c = line[i];
    if (c === '%') {
      flush(i);
      out.push([i, to, 'pl-c']);
      return;
    }
    if (c === '\\') {
      const end = macroEnd(line, i, GROUP);
      if (end >= 0 && end <= to) {
        flush(i);
        out.push([i, end, PAUSE.test(line.slice(i, i + 8)) ? 'pause' : 'tex']);
        i = plain = end;
      } else i += 2;
      continue;
    }
    if (c === '$') {
      const two = line[i + 1] === '$';
      const e = line.indexOf(two ? '$$' : '$', i + (two ? 2 : 1));
      if (e >= 0 && e < to) {
        flush(i);
        const end = e + (two ? 2 : 1);
        out.push([i, end, 'math']);
        i = plain = end;
        continue;
      }
    }
    i++;
  }
  flush(to);
}

/** Line tokens of a jimbeamer region (state.jr), or null when this line ends it before its start. */
function deckRegion(line, state) {
  const st = { ...state, first: false };
  const len = line.length;
  const out = [];
  const leave = () => ({ ...st, jr: '', jenv: '', para: false });
  switch (state.jr) {
    case 'meta':
      if (RE.frontEnd.test(line)) return { tokens: [[0, len, 'fm mk']], state: leave() };
      if (!line.trim()) return { tokens: [], state: leave() };
      if (RE.jbHeading.test(line) || RE.jbFenceLine.test(line)) return null;
      return { tokens: metaLine(line, true), state: st };
    case 'pre':
      if (/^[ \t]*@end(?:[ \t]+preamble)?[ \t]*$/.test(line)) return { tokens: [[0, len, 'pl-k']], state: leave() };
      if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) return null;
      latexTokens(line, 0, len, 'code', out);
      return { tokens: out, state: st };
    case 'env':
    case 'venv': {
      if (state.jr === 'env' && RE.jbHeading.test(line)) return null;
      const end = line.match(/^[ \t]*\\end\{([A-Za-z@*]+)\}/);
      if (end && end[1] === state.jenv) {
        latexTokens(line, 0, len, '', out);
        return { tokens: out, state: leave() };
      }
      if (state.jr === 'venv') return { tokens: len ? [[0, len, 'code']] : [], state: st };
      latexTokens(line, 0, len, 'code', out);
      return { tokens: out, state: st };
    }
    case 'dmath': {
      if (RE.jbFenceLine.test(line)) return null;
      const e = line.indexOf('$$');
      if (e < 0) return { tokens: len ? [[0, len, 'math']] : [], state: st };
      out.push([0, e + 2, 'math']);
      st.jr = '';
      inline(line, e + 2, len, '', out, st);
      st.para = true;
      return { tokens: out, state: st };
    }
    case 'bmath':
      if (!line.trim()) return { tokens: [], state: leave() };
      if (RE.jbFenceLine.test(line)) return null;
      return { tokens: len ? [[0, len, 'math']] : [], state: /\\\][ \t]*$/.test(line) ? leave() : st };
    default:
      return null;
  }
}

/** The tokens of a line jimbeamer reads as its own (a directive, a comment, raw LaTeX…), or null. */
function deckLine(line, state) {
  const st = { ...state, first: false };
  const len = line.length;
  const out = [];
  let m;
  // a % line is taken out before anything reads the deck: it ends nothing, not even a paragraph
  if (/^[ \t]*%/.test(line)) return { tokens: [[0, len, 'pl-c']], state: st };
  st.para = false;
  if (RE.jbPreamble.test(line)) return { tokens: [[0, len, 'pl-k']], state: { ...st, jr: 'pre' } };
  if (RE.jbEnd.test(line)) {
    const a = line.search(/\S/);
    return { tokens: [[a, line.trimEnd().length, 'pl-k']], state: st };
  }
  if ((m = line.match(RE.jbDirective))) {
    const a = m[1].length;
    const b = a + m[2].length;
    out.push([a, b, 'pl-k']);
    let i = b;
    const ov = line.slice(b).match(/^[ \t]*(<[^>\n]*>)/);
    if (ov) {
      const o = b + ov[0].length - ov[1].length;
      out.push([o, o + ov[1].length, 'pl-c1']);
      i = o + ov[1].length;
    }
    inline(line, i, len, '', out, st);
    st.para = false;
    return { tokens: out, state: st };
  }
  if (!state.para && /^===[ \t]*$/.test(line)) return { tokens: [[0, len, 'fm mk']], state: { ...st, jr: 'meta' } };
  if ((m = line.match(FOOT_DEF))) {
    // a footnote's definition: its label, then Markdown
    const e = m[0].length;
    out.push([e - m[1].length, e, 'ln mk']);
    inline(line, e, len, '', out, st);
    st.para = true;
    return { tokens: out, state: st };
  }
  if ((m = line.match(RE.jbBegin))) {
    latexTokens(line, 0, len, '', out);
    const name = m[2];
    const closed = line.indexOf(`\\end{${name}}`, m[0].length) >= 0;
    return { tokens: out, state: closed ? st : { ...st, jr: VERBATIM_ENVS.has(name) ? 'venv' : 'env', jenv: name } };
  }
  if (/^\s*\\\[/.test(line)) {
    if (/^\s*\\\[[ \t]*$/.test(line)) return { tokens: [[0, len, 'math']], state: { ...st, jr: 'bmath' } };
    if (/\\\][ \t]*$/.test(line)) return { tokens: [[0, len, 'math']], state: st };
  }
  return null;
}

/**
 * Tokenize one line of a jimbeamer deck (`state` from DECK_START): its regions and lines of
 * its own, and the rest as Markdown, with jimbeamer's inline constructs (see tokenizeLine).
 */
export function tokenizeDeckLine(line, state = DECK_START, next = undefined) {
  if (line.length <= LONG_LINE) {
    if (state.jr) {
      const r = deckRegion(line, state);
      if (r) return r;
      state = { ...state, jr: '', jenv: '' };
    }
    if (state.front) {
      if (RE.frontEnd.test(line)) return { tokens: [[0, line.length, 'fm mk']], state: { ...state, first: false, front: false } };
      // a heading or a fence ends a block that was never closed, as in the vim file
      if (!RE.jbHeading.test(line) && !RE.jbFenceLine.test(line)) return { tokens: metaLine(line, false), state: { ...state, first: false } };
      state = { ...state, front: false };
    }
    if (!state.fence && !state.comment && !(state.first && RE.front.test(line))) {
      const r = deckLine(line, state);
      if (r) return r;
    }
  }
  return tokenizeLine(line, state, next);
}

/**
 * Tokenize one line. `next` is the line after it (undefined for the last).
 * @returns {{tokens: Token[], state: LineState}}
 */
export function tokenizeLine(line, state = START, next = undefined) {
  const out = [];
  const st = { ...state, first: false };
  const len = line.length;

  // front matter: only from the very first line, up to --- or ...
  if (state.first && RE.front.test(line)) {
    out.push([0, len, 'fm mk']);
    return { tokens: out, state: { ...st, front: true, para: false } };
  }
  if (state.front) {
    if (RE.frontEnd.test(line)) {
      out.push([0, len, 'fm mk']);
      return { tokens: out, state: { ...st, front: false } };
    }
    if (len) out.push([0, len, 'fm']);
    return { tokens: out, state: st };
  }

  // inside a fenced block, until a fence as long (a quoted fence also ends with its quote)
  if (state.fence) {
    const q = state.fq ? line.match(RE.quote) : null;
    if (!state.fq || q) {
      const at = q ? q[0].length : 0;
      const rest = line.slice(at);
      const f = rest.match(/^([ \t]*)(`{3,}|~{3,})[ \t]*$/);
      if (q) out.push([0, at, 'qt']);
      if (f && f[2][0] === state.fence[0] && f[2].length >= state.fence.length
        && fenceIndent(f[1], state, q ? quoteDepth(q[0]) : 0)) {
        out.push([at, len, 'fence']);
        return { tokens: out, state: { ...st, fence: '', fq: false, lang: '', inner: '' } };
      }
      if (state.lang) {
        // code in a language: its own colours, its state carried to the next line
        const r = tokenizeCode(at ? line.slice(at) : line, state.lang, state.inner);
        st.inner = r.state;
        if (len <= LONG_LINE) for (const [a, b, c] of r.tokens) out.push([a + at, b + at, c]);
      } else if (len > at) out.push([at, len, 'code']);
      return { tokens: out, state: st };
    }
    st.fence = '';
    st.fq = false;
    st.lang = '';
    st.inner = '';
  }

  // an HTML comment left open on an earlier line
  let from = 0;
  if (state.comment) {
    const e = line.indexOf('-->');
    if (e < 0) {
      if (len) out.push([0, len, 'html']);
      return { tokens: out, state: st };
    }
    out.push([0, e + 3, 'html']);
    from = e + 3;
    st.comment = false;
  }

  if (from === 0 && !line.trim()) {
    st.para = false;
    return { tokens: out, state: st };
  }

  // a very long line (minified HTML, a data: URL) stays plain: thousands of spans in it would
  // cost more at every keystroke than the colours are worth
  if (len > LONG_LINE) {
    if (from === 0 && !state.para) st.list = within(state.list, columns(line.match(/^[ \t]*/)[0]));
    st.para = from === 0;
    return { tokens: out, state: st };
  }

  // block quote markers, then whatever the quote holds
  let at = from;
  if (from === 0) {
    const q = line.match(RE.quote);
    if (q) {
      out.push([0, q[0].length, 'qt']);
      at = q[0].length;
    }
  }
  const quoted = at > 0 && from === 0;
  const body = line.slice(at);
  let m;
  st.para = false;
  // a quote marker alone: a blank line in the quote
  if (quoted && !body.trim()) return { tokens: out, state: st };
  // the list items this line is in: those it is indented into (or, below, all of them when
  // it carries on a paragraph); none when it is in another quote than they are
  const depth = from === 0 ? quoteDepth(line.slice(0, at)) : state.lq;
  const indent = columns(body.match(/^[ \t]*/)[0]);
  if (from === 0) {
    st.list = depth === state.lq ? within(state.list, indent) : START.list;
    st.lq = depth;
  }

  if (from === 0 && (m = body.match(RE.fence)) && !(m[2][0] === '`' && m[3].includes('`'))
    && fenceIndent(m[1], state, depth)) {
    out.push([at, len, 'fence']);
    st.fence = m[2];
    st.fq = quoted;
    st.lang = fenceLanguage(m[3]);
    st.inner = CODE_START;
  } else if (from === 0 && (m = body.match(RE.atx))) {
    const markEnd = at + m[0].length;
    out.push([at + m[1].length, markEnd, 'hd mk']);
    const attrs = state.jb ? body.slice(m[0].length).match(RE.jbAttrs) : null;
    const close = attrs ? null : body.slice(m[0].length).match(RE.atxClose);
    const textEnd = attrs ? markEnd + attrs.index : close ? len - close[0].length : len;
    inline(line, markEnd, textEnd, 'hd', out, st);
    if (close) out.push([textEnd, len, 'hd mk']);
    if (attrs) headingAttrs(line, textEnd, out);
  } else if (from === 0 && state.para && RE.setext.test(body)) {
    out.push([at, len, 'hd mk']);
  } else if (from === 0 && RE.hr.test(body)) {
    out.push([at, len, 'mk']);
  } else if (from === 0 && (m = body.match(state.jb ? RE.jbList : RE.list))) {
    const markEnd = at + m[0].length;
    out.push([at + m[1].length, markEnd, 'li']);
    // the item's content starts after the marker and 1 to 4 spaces (1 when there are more,
    // or nothing)
    const mark = columns(m[1]) + m[2].length;
    const after = body.slice(m[0].length);
    const gap = columns(after.match(/^[ \t]*/)[0], mark) - mark;
    const content = mark + (gap > 4 || !after.trim() ? 1 : gap);
    st.list = [...st.list, content];
    let t = markEnd;
    const task = line.slice(markEnd).match(RE.task);
    if (task) {
      t = markEnd + task[0].length;
      out.push([markEnd + task[1].length, t, 'tk']);
    }
    inline(line, t, len, '', out, st);
  } else if (from === 0 && (m = body.match(RE.def))) {
    const s = at + m[1].length;
    const e = s + m[2].length;
    out.push([s, e, 'ln']);
    if (m[4]) out.push([e + m[3].length, e + m[3].length + m[4].length, 'url']);
    inline(line, e + m[3].length + m[4].length, len, '', out, st);
  } else if (from === 0 && RE.table.test(body)) {
    out.push([at, len, 'mk']);
  } else {
    // paragraph text, perhaps the heading of a setext underline below
    const heading = from === 0 && next !== undefined && RE.setext.test(next.replace(RE.quote, ''))
      && !(quoted && !RE.quote.test(next));
    inline(line, at, len, heading ? 'hd' : '', out, st);
    st.para = from === 0;
    // carrying on a paragraph (in an item, or lazily, even out of its quote): still in them
    if (from === 0 && state.para) {
      st.list = state.list;
      st.lq = state.lq;
    }
  }
  return { tokens: out, state: st };
}

/**
 * Tokenize every line.
 * @returns {{tokens: Token[][], states: LineState[]}} states[i] is the state line i starts
 *   in, and states[lines.length] the one after the last
 */
export function tokenizeAll(lines, syntax = MARKDOWN) {
  let st = syntax.start;
  const states = [st];
  const tokens = [];
  for (let i = 0; i < lines.length; i++) {
    const r = syntax.line(lines[i], st, lines[i + 1]);
    tokens.push(r.tokens);
    states.push((st = r.state));
  }
  return { tokens, states };
}

/**
 * After an edit turned lines [a, oldEnd) into [a, newEnd) of `lines`, bring `tokens` and
 * `states` (as tokenizeAll gives them, for the text before) up to date, in place. It
 * tokenizes again from the line above the edit (a setext heading looks at the next line)
 * until the state after a line at or past the edit is what the line after it started in
 * before: from there on nothing changes. Gives up, returning -1, when that is more than
 * `limit` lines past the edit (a code fence opened above the rest of the document); the
 * caller then tokenizes everything. Otherwise returns the end of the lines tokenized again,
 * which start at max(0, a - 1). `syntax`: the tokenizer (MARKDOWN, or syntaxFor's).
 */
export function retokenize(lines, tokens, states, a, oldEnd, newEnd, limit = Infinity, syntax = MARKDOWN) {
  // shift the states after the edit to their new places, the lines in it unknown: from
  // newEnd on, each is what its line started in before (the stop condition), except that
  // when lines were only deleted, newEnd is a, whose state is still that of the line above:
  // `boundary` stands for it then
  const boundary = states[oldEnd];
  if (newEnd > a) {
    const fresh = new Array(newEnd - a - 1).fill(null);
    if (oldEnd === a) fresh.push(boundary);
    states.splice(a + 1, Math.max(0, oldEnd - a - 1), ...fresh);
  } else {
    states.splice(a + 1, oldEnd - a);
  }
  tokens.splice(a, oldEnd - a, ...new Array(newEnd - a).fill(null));
  let i = Math.max(0, a - 1);
  let st = states[i];
  const n = lines.length;
  while (i < n) {
    if (i > newEnd + limit) return -1;
    const r = syntax.line(lines[i], st, lines[i + 1]);
    tokens[i] = r.tokens;
    st = r.state;
    i++;
    const was = i === newEnd ? boundary : states[i];
    states[i] = st;
    if (i >= newEnd && syntax.key(was) === syntax.key(st)) break;
  }
  return i;
}

/**
 * @typedef {{start: any, line(line: string, state: any, next?: string): {tokens: Token[], state: any},
 *   key(state: any): string}} Syntax  how the source panel colours a kind of file
 */

/** @type {Syntax} Markdown */
export const MARKDOWN = Object.freeze({ start: START, line: tokenizeLine, key: stateKey });

/** @type {Syntax} a jimbeamer deck: Markdown and what jimbeamer adds to it */
export const JIMBEAMER = Object.freeze({ start: DECK_START, line: tokenizeDeckLine, key: deckKey });

const CODE = new Map();

/**
 * The tokenizer for a file in `lang` ('markdown', 'jimbeamer', or a name highlight.js's languageOf gives),
 * or null when there is none (plain text). The same object for the same language, so that
 * the page can tell when it changes.
 * @returns {Syntax|null}
 */
export function syntaxFor(lang) {
  if (lang === 'markdown') return MARKDOWN;
  if (lang === 'jimbeamer') return JIMBEAMER;
  if (!lang) return null;
  if (!CODE.has(lang)) {
    CODE.set(lang, Object.freeze({
      start: CODE_START,
      line(line, state) {
        const r = tokenizeCode(line, lang, state);
        // a very long line (minified code) stays plain, as in Markdown, but its state counts
        return line.length > LONG_LINE ? { tokens: [], state: r.state } : r;
      },
      key: (s) => s,
    }));
  }
  return CODE.get(lang);
}

/** The column after `s` (spaces and tabs, tab stops every 4), starting at column `col`. */
function columns(s, col = 0) {
  for (const c of s) col = c === '\t' ? col + 4 - (col % 4) : col + 1;
  return col;
}

/** How many quotes a line's quote markers open. */
const quoteDepth = (q) => q.split('>').length - 1;

/** The list items (by content column) a line indented `indent` columns is still in. */
function within(list, indent) {
  let k = list.length;
  while (k && list[k - 1] > indent) k--;
  return k === list.length ? list : list.slice(0, k);
}

/**
 * Whether a fence may be indented `ws` in the state before its line, `depth` quotes deep: at
 * most 3 columns past the content of the list item it is in (or the margin); 4 make an
 * indented code block, or carry on a paragraph.
 */
function fenceIndent(ws, state, depth) {
  const col = columns(ws);
  const items = depth === state.lq ? within(state.list, col) : [];
  return col - (items.length ? items[items.length - 1] : 0) <= 3;
}

/** The tokens of a heading's attribute list at line[from…]: `{.class #label key=value}`. */
function headingAttrs(line, from, out) {
  const open = line.indexOf('{', from);
  const close = line.lastIndexOf('}');
  if (open > from) out.push([from, open, 'hd']);
  out.push([open, open + 1, 'hd mk']);
  const re = /([.#][-\w]+)|([-\w]+=[^{}\s]+)/g;
  re.lastIndex = open + 1;
  let m;
  while ((m = re.exec(line)) && m.index < close) {
    out.push([m.index, m.index + m[0].length, m[1] ? (m[1][0] === '#' ? 'ln' : 'pl-en') : 'pl-c1']);
  }
  out.push([close, close + 1, 'hd mk']);
}

const PUNCT = /[!-/:-@[-`{-~]/;
const ALNUM = /[\p{L}\p{N}]/u;
const SPACE = /\s/;
const STOPS = /[\\`<[!*_~h]/g;
const DECK_STOPS = /[\\`<[!*_~h$=]/g;
const TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s+[^<>]*)?\/?>/y;
const AUTOLINK = /<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>@]+)>/y;
const BARE_URL = /https?:\/\/[^\s<]*[^\s<.,:;"')\]*_~]/y;

/** Add the inline tokens of line[from, to) to `out`, every one also carrying `base`. */
function inline(line, from, to, base, out, st) {
  const cls = (c) => (base ? `${base} ${c}` : c);
  let plain = from;
  const flush = (j) => {
    if (base && j > plain) out.push([plain, j, base]);
  };
  const emit = (s, e, c) => {
    flush(s);
    if (e > s) out.push([s, e, cls(c)]);
    plain = e;
  };
  let i = from;
  const jb = st.jb;
  const stops = jb ? DECK_STOPS : STOPS;
  while (i < to) {
    stops.lastIndex = i;
    const hit = stops.exec(line);
    if (!hit || hit.index >= to) break;
    i = hit.index;
    const c = line[i];

    if (jb && c === '\\') {
      // raw LaTeX: a macro and its arguments, \pausex, and \( maths \)
      const end = macroEnd(line, i, GROUP);
      if (end >= 0 && end <= to) {
        emit(i, end, PAUSE.test(line.slice(i, i + 8)) ? 'pause' : 'tex');
        i = end;
        continue;
      }
      if (line[i + 1] === '(') {
        const e = line.indexOf('\\)', i + 2);
        if (e >= 0 && e + 2 <= to) {
          emit(i, e + 2, 'math');
          i = e + 2;
          continue;
        }
      }
    }

    if (c === '$') {
      // only in a deck: maths, $…$ on one line, $$…$$ perhaps over several
      if (line[i + 1] === '$') {
        const e = line.indexOf('$$', i + 2);
        if (e >= 0 && e + 2 <= to) {
          emit(i, e + 2, 'math');
          i = e + 2;
        } else {
          emit(i, to, 'math');
          st.jr = 'dmath';
          i = to;
        }
        continue;
      }
      let e = -1;
      if (line[i + 1] && !/[ \t$]/.test(line[i + 1])) {
        for (let k = i + 1; k < to; k++) {
          if (line[k] === '\\') { k++; continue; }
          if (line[k] === '$') { e = k; break; }
        }
      }
      if (e > 0) {
        emit(i, e + 1, 'math');
        i = e + 1;
      } else i++;
      continue;
    }

    if (c === '=') {
      // only in a deck: ==highlight==, not against a space, and not a run of three
      HIGHLIGHT.lastIndex = i;
      const h = line[i - 1] !== '=' && line[i - 1] !== '\\' && HIGHLIGHT.exec(line);
      if (h && HIGHLIGHT.lastIndex <= to) {
        const e = HIGHLIGHT.lastIndex - 2;
        const o = i + h[1].length + 2;
        const hl = h[1][0] === '+' ? 'hl hl-plus' : h[1][0] === '-' ? 'hl hl-minus' : 'hl';
        emit(i, o, 'mk');
        inline(line, o, e, cls(hl), out, st);
        plain = e;
        emit(e, e + 2, 'mk');
        i = e + 2;
      } else {
        while (line[i] === '=') i++;
      }
      continue;
    }

    if (c === '\\') {
      if (i + 1 < to && PUNCT.test(line[i + 1])) {
        emit(i, i + 2, 'mk');
        i += 2;
      } else i++;
      continue;
    }

    if (c === '`') {
      let n = 1;
      while (line[i + n] === '`') n++;
      const run = '`'.repeat(n);
      let j = line.indexOf(run, i + n);
      while (j >= 0 && j + n <= to && line[j + n] === '`') {
        let k = j;
        while (line[k] === '`') k++;
        j = line.indexOf(run, k);
      }
      if (j >= 0 && j + n <= to) {
        emit(i, j + n, 'code');
        i = j + n;
      } else i += n;
      continue;
    }

    if (c === '<') {
      if (line.startsWith('<!--', i)) {
        const e = line.indexOf('-->', i + 4);
        if (e >= 0 && e + 3 <= to) {
          emit(i, e + 3, 'html');
          i = e + 3;
        } else {
          emit(i, to, 'html');
          st.comment = true;
          i = to;
        }
        continue;
      }
      AUTOLINK.lastIndex = i;
      if (AUTOLINK.test(line) && AUTOLINK.lastIndex <= to) {
        emit(i, AUTOLINK.lastIndex, 'url');
        i = AUTOLINK.lastIndex;
        continue;
      }
      TAG.lastIndex = i;
      if (TAG.test(line) && TAG.lastIndex <= to) {
        emit(i, TAG.lastIndex, 'html');
        i = TAG.lastIndex;
        continue;
      }
      i++;
      continue;
    }

    if (c === '[' || (c === '!' && line[i + 1] === '[')) {
      const open = c === '!' ? i + 1 : i;
      const close = matching(line, open, to, '[', ']');
      if (jb && c === '[' && line[i + 1] === '^' && close > i + 2 && !/\s/.test(line.slice(i + 2, close))) {
        // a footnote's reference
        emit(i, close + 1, 'ln');
        i = close + 1;
        continue;
      }
      if (jb && c === '[' && close > 0 && line[close + 1] === '{') {
        // [text]{.macro}: a bracketed span
        const e = line.indexOf('}', close + 2);
        if (e > 0 && e < to && line.slice(close + 2, e).indexOf('{') < 0) {
          emit(i, i + 1, 'mk');
          inline(line, i + 1, close, base, out, st);
          plain = close;
          emit(close, close + 1, 'mk');
          emit(close + 1, e + 1, 'tex');
          i = e + 1;
          continue;
        }
      }
      if (close > 0 && (line[close + 1] === '(' || line[close + 1] === '[')) {
        const end = matching(line, close + 1, to, line[close + 1], line[close + 1] === '(' ? ')' : ']');
        if (end > 0) {
          emit(i, open + 1, 'ln mk');
          inline(line, open + 1, close, cls('ln'), out, st);
          plain = close;
          emit(close, close + 2, 'ln mk');
          emit(close + 2, end, line[close + 1] === '(' ? 'url' : 'ln');
          emit(end, end + 1, 'ln mk');
          i = end + 1;
          // a deck's image takes an attribute list: ![](x.png){width=0.5}
          if (jb && c === '!' && line[i] === '{') {
            const e = line.indexOf('}', i);
            if (e > 0 && e < to) {
              emit(i, e + 1, 'mk');
              i = e + 1;
            }
          }
          continue;
        }
      }
      i++;
      continue;
    }

    if (c === 'h') {
      BARE_URL.lastIndex = i;
      if ((i === 0 || !ALNUM.test(line[i - 1])) && BARE_URL.test(line) && BARE_URL.lastIndex <= to) {
        emit(i, BARE_URL.lastIndex, 'url');
        i = BARE_URL.lastIndex;
      } else i++;
      continue;
    }

    if (c === '!') {
      i++;
      continue;
    }

    // * _ ~: emphasis, strong, strikethrough
    let n = 1;
    while (line[i + n] === c) n++;
    const after = line[i + n];
    const before = line[i - 1];
    const opens = after !== undefined && i + n < to && !SPACE.test(after) && !(c === '_' && before && ALNUM.test(before));
    let done = false;
    if (opens) {
      // (in a deck a single ~ is a tie: only ~~ strikes out)
      const lens = c === '~' ? (n === 2 || (n === 1 && !jb) ? [n] : []) : [Math.min(n, 3), 2, 1].filter((l, k, a) => l <= n && a.indexOf(l) === k);
      for (const l of lens) {
        const j = closer(line, c, l, i + l + (n - l), to);
        if (j < 0) continue;
        const kind = c === '~' ? 'del' : l === 1 ? 'em' : l === 2 ? 'strong' : 'strong em';
        emit(i + n - l, i + n, 'mk');
        inline(line, i + n, j, cls(kind), out, st);
        plain = j;
        emit(j, j + l, 'mk');
        i = j + l;
        done = true;
        break;
      }
    }
    if (!done) i += n;
  }
  flush(to);
}

/** Where a run of exactly `l` × `c` closes emphasis, searching line[from, to); -1 if nowhere. */
function closer(line, c, l, from, to) {
  for (let j = from; j + l <= to; j++) {
    if (line[j] === '`') {
      // code spans take precedence over emphasis
      let n = 1;
      while (line[j + n] === '`') n++;
      const e = line.indexOf('`'.repeat(n), j + n);
      if (e >= 0 && e < to) j = e + n - 1;
      continue;
    }
    if (line[j] === '\\') { j++; continue; }
    if (line[j] !== c) continue;
    let n = 1;
    while (line[j + n] === c) n++;
    if (n >= l && j > from && !SPACE.test(line[j - 1]) && !(c === '_' && ALNUM.test(line[j + n] || ''))) {
      return j + n - l;
    }
    j += n - 1;
  }
  return -1;
}

/** The bracket closing the one at `at` (nesting allowed, escapes skipped), or -1. */
function matching(line, at, to, open, close) {
  let depth = 0;
  for (let j = at; j < to; j++) {
    const ch = line[j];
    if (ch === '\\') { j++; continue; }
    if (ch === '`' && open === '[') {
      // a code span may hold brackets
      let n = 1;
      while (line[j + n] === '`') n++;
      const e = line.indexOf('`'.repeat(n), j + n);
      if (e >= 0 && e < to) { j = e + n - 1; continue; }
    }
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return j;
  }
  return -1;
}

/**
 * Split ranges of the whole text (find matches) into ranges per line.
 * @param {string[]} lines
 * @param {{start: number, end: number}[]} ranges sorted, not overlapping
 * @param {(index: number) => string} cls the class for the i-th range
 * @returns {Map<number, Token[]>} line number -> its pieces
 */
export function rangesByLine(lines, ranges, cls) {
  const by = new Map();
  let line = 0;
  let lineStart = 0;
  for (let k = 0; k < ranges.length; k++) {
    const { start, end } = ranges[k];
    if (end <= start) continue;
    while (line < lines.length - 1 && lineStart + lines[line].length < start) {
      lineStart += lines[line].length + 1;
      line++;
    }
    let l = line;
    let ls = lineStart;
    while (l < lines.length && ls < end) {
      const a = Math.max(start, ls) - ls;
      const b = Math.min(end, ls + lines[l].length) - ls;
      if (b > a) {
        if (!by.has(l)) by.set(l, []);
        by.get(l).push([a, b, cls(k)]);
      }
      ls += lines[l].length + 1;
      l++;
    }
  }
  return by;
}

const esc = (s) => s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'));

/**
 * One line as HTML: the text, escaped, in spans carrying the classes of the tokens and
 * marks (find matches) over it. Both lists are sorted and do not overlap among themselves.
 */
export function lineHtml(line, tokens = [], marks = []) {
  if (!tokens.length && !marks.length) return esc(line);
  const cuts = new Set([0, line.length]);
  for (const [a, b] of tokens) { cuts.add(a); cuts.add(b); }
  for (const [a, b] of marks) { cuts.add(Math.min(a, line.length)); cuts.add(Math.min(b, line.length)); }
  const pts = [...cuts].sort((x, y) => x - y);
  let t = 0;
  let k = 0;
  let html = '';
  for (let p = 0; p < pts.length - 1; p++) {
    const a = pts[p];
    const b = pts[p + 1];
    if (b <= a) continue;
    while (t < tokens.length && tokens[t][1] <= a) t++;
    while (k < marks.length && marks[k][1] <= a) k++;
    const c = [];
    if (t < tokens.length && tokens[t][0] <= a) c.push(tokens[t][2]);
    if (k < marks.length && marks[k][0] <= a) c.push(marks[k][2]);
    const s = esc(line.slice(a, b));
    html += c.length ? `<span class="${c.join(' ')}">${s}</span>` : s;
  }
  return html;
}
