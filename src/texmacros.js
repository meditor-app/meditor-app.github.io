// TeX macros of a document's own: \newcommand and its kin, defined and expanded as TeX does,
// before the maths (texmath.js) or the LaTeX in prose (jimbeamer.js) is read.
//
// Pure (no DOM). Definitions: \newcommand, \renewcommand, \providecommand (starred too), with
// `[n]` arguments and an optional `[default]` for #1; \DeclareMathOperator (and *), as
// \operatorname; \def, \gdef, \edef, \xdef with plain `#1#2` parameters (\edef does not expand
// its body first); \let\a\b (or \let\a=\b). A macro is a Map entry, name (no backslash) →
// {nargs, default, body}: `default` a string, or null/undefined for none, `body` TeX with #1….
//
// Expansion is TeX's: a macro's replacement goes back in front of what is left to read, so it
// may take its arguments from what follows it, and is read again (a macro in a macro). An
// argument is a {group} or one token; a control word swallows the spaces after it.
//
// Bounded: a macro nested deeper than MACRO_DEPTH, or one use that makes more than MACRO_WORK
// tokens, or a call whose output passes OUTPUT_LIMIT tokens (\def\a{\a\a}, a chain of macros
// each doubling the last), stops at once, and in its place goes an error marker:
// ERR_OPEN + message + ERR_CLOSE (private-use characters), which texmath.js and jimbeamer.js
// show as the error. A macro that blew up once does so again at once. Text with no macro of
// the map and no definition is returned as it is, after one regular-expression scan.

export const MACRO_DEPTH = 100;
export const MACRO_WORK = 20000;
const OUTPUT_BASE = 100000;
const OUTPUT_PER_TOKEN = 20;

export const ERR_OPEN = '';
export const ERR_CLOSE = '';

const DEFINERS = new Set(['newcommand', 'renewcommand', 'providecommand', 'DeclareMathOperator', 'def', 'gdef', 'edef', 'xdef', 'let']);
/** A definition's command, somewhere in the text. */
export const DEFINER = /\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|[gex]?def|let)(?![A-Za-z])/;
const NAMES = /\\([A-Za-z]+)/g;

// a control word or symbol, an error marker, a character that means something here, a
// comment, white space, or a run of anything else
const TOKEN = /\\(?:[A-Za-z]+|[\s\S]?)|[^]*?|[{}[\]*=#]|%[^\n]*|\s+|[^\\{}[\]*=#%\s]+/g;
const isWord = (t) => t.length > 1 && t[0] === '\\' && /[A-Za-z]/.test(t[1]);
const isSpace = (t) => t.length > 0 && /^\s/.test(t);
const isRun = (t) => !(t[0] === '\\' || t[0] === '' || t[0] === '%' || /^\s/.test(t) || (t.length === 1 && '{}[]*=#'.includes(t)));

/** The tokens of `s`, as strings. */
export function tokenize(s) {
  return String(s).match(TOKEN) || [];
}

/** Tokens back to text: a control word keeps apart from a letter after it. */
function untokenize(tokens) {
  const out = [];
  let word = false;
  for (const t of tokens) {
    if (word && /^[A-Za-z]/.test(t)) out.push(' ');
    out.push(t);
    word = isWord(t);
  }
  return out.join('');
}

/** An error marker, as the expansion's output. */
export const errorMarker = (message) => `${ERR_OPEN}${String(message).replace(/[]/g, '')}${ERR_CLOSE}`;

// a macro's body, read once: tokens, with its parameters as the numbers 1–9
const BODIES = new WeakMap();
function bodyOf(entry) {
  let b = BODIES.get(entry);
  if (b) return b;
  b = [];
  const t = tokenize(entry.body ?? '');
  for (let k = 0; k < t.length; k++) {
    if (t[k] !== '#') { b.push(t[k]); continue; }
    const n = t[k + 1];
    if (n === '#') { b.push('#'); k++; continue; }
    if (n !== undefined && /^[1-9]/.test(n) && isRun(n)) {
      b.push(+n[0]);
      if (n.length > 1) b.push(n.slice(1));
      k++;
      continue;
    }
    b.push('#');
  }
  BODIES.set(entry, b);
  return b;
}
// macros that ran away: their message, given again at once
const BAD = new WeakMap();

/** Whether `s` holds anything to expand or define. */
export function hasMacros(s, macros) {
  if (DEFINER.test(s)) return true;
  if (!macros || !macros.size) return false;
  for (const m of s.matchAll(NAMES)) if (macros.has(m[1])) return true;
  return false;
}

/**
 * `src` with the macros of `macros` expanded and its definitions taken out (and made).
 * Options:
 * - scoped: definitions last until the end of `src` (a formula in LaTeX is a group); otherwise
 *   they go into `macros`, for what is read next (MathJax: later formulas of the page);
 * - strict: as LaTeX, \newcommand of a macro already defined (here) is an error, and is not made;
 * - preamble: false, and \DeclareMathOperator is an error (LaTeX allows it only there);
 * - collect: only make the definitions, expand and return nothing (a preamble);
 * - globals: a Map that \gdef and \xdef also put theirs in (for the caller's scopes);
 * - hashes: '##' is '#' in text with a definition (it was a macro's argument first: the body
 *   of a beamer frame that is not fragile).
 * @param {string} src
 * @param {Map<string, {nargs?: number, default?: string|null, body: string}>} macros
 * @returns {string}
 */
export function expandMacros(src, macros, opts = {}) {
  const s = String(src);
  if (!hasMacros(s, macros)) return opts.collect ? '' : s;
  const { scoped = false, strict = false, preamble = true, collect = false, globals = null } = opts;
  const local = scoped ? new Map() : null;
  const lookup = (name) => (local && local.has(name) ? local.get(name) : macros.get(name));
  const store = (name, entry, global) => {
    if (local && !global) local.set(name, entry);
    else macros.set(name, entry);
    if (global && globals) globals.set(name, entry);
  };

  // what is left to read, last first; and how deep in expansions each token was made
  const st = tokenize(opts.hashes && DEFINER.test(s) ? s.replace(/##/g, '#') : s).reverse();
  const dp = new Array(st.length).fill(0);
  let depth = 0; // of the token just read
  let floor = 0; // the text below the macro being expanded (see `top`)
  let readText = false; // whether its expansion read some of that text
  const pop = () => {
    depth = dp.pop() ?? 0;
    const t = st.pop();
    if (st.length < floor) readText = true;
    return t;
  };
  const unread = (t, d) => { st.push(t); dp.push(d); };
  const peek = () => st[st.length - 1];
  const skipSpace = () => { while (st.length && (isSpace(peek()) || peek()[0] === '%')) pop(); };
  // a {group}'s tokens, its `{` read
  const group = () => {
    const out = [];
    let level = 0;
    while (st.length) {
      const t = pop();
      if (t === '{') level++;
      else if (t === '}' && level-- === 0) return out;
      out.push(t);
    }
    return out;
  };
  // an argument: a group's tokens, or one token; null at a `}` or the end
  const arg = () => {
    skipSpace();
    if (!st.length || peek() === '}') return null;
    const t = pop();
    if (t === '{') return group();
    if (isRun(t) && t.length > 1) {
      const first = String.fromCodePoint(t.codePointAt(0));
      if (first.length < t.length) unread(t.slice(first.length), depth);
      return [first];
    }
    return [t];
  };
  // an optional [argument]: its tokens, or null
  const opt = () => {
    skipSpace();
    if (peek() !== '[') return null;
    pop();
    const out = [];
    let level = 0;
    while (st.length) {
      const t = pop();
      if (t === '{') level++;
      else if (t === '}') level--;
      else if (t === ']' && level <= 0) return out;
      out.push(t);
    }
    return out;
  };
  // a macro's name: \foo, or {\foo}
  const nameArg = () => {
    const a = arg();
    const toks = a && a.filter((t) => !isSpace(t));
    return toks && toks.length === 1 && toks[0][0] === '\\' && toks[0].length > 1 ? toks[0].slice(1) : null;
  };

  const out = [];
  let count = 0;
  const limit = OUTPUT_BASE + OUTPUT_PER_TOKEN * st.length;
  const emit = (t) => { if (!collect) { out.push(t); count++; } };
  const fail = (message) => emit(errorMarker(message));

  /** A definition, its command `cmd` read. */
  const define = (cmd) => {
    if (cmd === 'let') {
      skipSpace();
      const t = pop();
      if (!t || t[0] !== '\\' || t.length < 2) return fail('\\let: no name');
      skipSpace();
      if (peek() === '=') { pop(); skipSpace(); }
      const target = arg();
      if (!target || target.length !== 1) return fail(`\\let${t}: nothing to copy`);
      const to = target[0];
      const known = to[0] === '\\' && to.length > 1 && lookup(to.slice(1));
      store(t.slice(1), known || { nargs: 0, body: to, noexpand: true }, false);
      return undefined;
    }
    const global = cmd === 'gdef' || cmd === 'xdef';
    if (cmd.endsWith('def')) {
      skipSpace();
      const t = pop();
      if (!t || t[0] !== '\\' || t.length < 2) return fail(`\\${cmd}: no name`);
      // the parameter text: #1#2…, up to the body's `{`
      let nargs = 0;
      let plain = true;
      while (st.length && peek() !== '{') {
        const p = pop();
        if (p === '#' && peek() !== undefined && peek()[0] === String(nargs + 1)) {
          const n = pop();
          if (n.length > 1) unread(n.slice(1), depth);
          nargs++;
        } else if (!isSpace(p)) plain = false;
      }
      if (!st.length) return fail(`\\${cmd}${t}: no body`);
      pop();
      const body = group();
      if (!plain) return fail(`\\${cmd}${t}: delimited parameters are not read here`);
      store(t.slice(1), { nargs, default: null, body: untokenize(body) }, global);
      return undefined;
    }
    let star = false;
    skipSpace();
    if (peek() === '*') { pop(); star = true; }
    const name = nameArg();
    if (!name) return fail(`\\${cmd}: no name`);
    if (cmd === 'DeclareMathOperator') {
      const body = arg();
      if (!body) return fail(`\\${cmd}{\\${name}}: no body`);
      if (!preamble) return fail(`\\${cmd}{\\${name}}: can be used only in the preamble`);
      store(name, { nargs: 0, default: null, body: `\\operatorname${star ? '*' : ''}{${untokenize(body)}}` }, false);
      return undefined;
    }
    let nargs = 0;
    const n = opt();
    if (n) {
      const v = untokenize(n).trim();
      if (!/^[0-9]$/.test(v)) return fail(`\\${cmd}{\\${name}}: [${v}] is not a number of arguments (0–9)`);
      nargs = +v;
    }
    let dflt = null;
    if (n && nargs > 0) {
      const d = opt();
      if (d) dflt = untokenize(d);
    }
    const body = arg();
    if (!body) return fail(`\\${cmd}{\\${name}}: no body`);
    const exists = !!lookup(name);
    if (cmd === 'providecommand' && exists) return undefined;
    if (cmd === 'newcommand' && strict && exists) return fail(`\\newcommand{\\${name}}: \\${name} is already defined (\\renewcommand redefines it)`);
    store(name, { nargs, default: dflt, body: untokenize(body) }, false);
    return undefined;
  };

  let top = null; // the macro being expanded, read from the text itself
  let work = 0; // tokens its expansion made so far
  let mark = 0; // where its output starts
  let topName = '';
  while (st.length) {
    const t = pop();
    if (t.length < 2 || t[0] !== '\\' || !/[A-Za-z]/.test(t[1])) {
      if (!collect) emit(t);
      continue;
    }
    const name = t.slice(1);
    if (DEFINERS.has(name) && !(local?.has(name) || macros.has(name))) {
      define(name);
      continue;
    }
    if (collect) continue;
    const e = lookup(name);
    if (!e) { emit(t); continue; }
    const atTop = depth === 0;
    if (atTop) { top = e; topName = t; work = 0; mark = out.length; }
    const d = depth + 1;
    // its arguments
    const nargs = Math.max(0, Math.min(9, e.nargs | 0));
    const args = [];
    if (e.default != null && nargs > 0) {
      args.push(opt() ?? tokenize(e.default));
      for (let k = 1; k < nargs; k++) args.push(arg() ?? []);
    } else for (let k = 0; k < nargs; k++) args.push(arg() ?? []);
    if (atTop) { floor = st.length; readText = false; }
    const bad = BAD.get(e) || (d > MACRO_DEPTH ? `${t}: macros nested over ${MACRO_DEPTH} deep` : '');
    if (!bad && e.noexpand) { emit(e.body); continue; }
    const made = [];
    if (!bad) {
      for (const x of bodyOf(e)) {
        if (typeof x === 'number') { if (x <= nargs) for (const a of args[x - 1]) made.push(a); } else made.push(x);
      }
      work += made.length + 1;
    }
    const message = bad || (work > MACRO_WORK ? `${top ? topName : t}: expands to over ${MACRO_WORK} tokens` : '');
    if (message) {
      // the whole of the macro read from the text goes: what it made so far is dropped
      // Kept for next time only if it would fail again whatever follows: not a macro given
      // arguments (\wrap{\loop} says nothing of \wrap{x}), nor one that read the text after
      // it (\def\w{\wrap}). Nor the macro nested too deep: an innocent \x in \def\l{\x\l}.
      if (top && !top.nargs && !readText) BAD.set(top, message);
      while (st.length && dp[dp.length - 1] > 0) pop();
      if (top) { count -= out.length - mark; out.length = mark; }
      fail(message);
      top = null;
      continue;
    }
    // a control word swallows the spaces after it (not a blank line)
    if (nargs === 0 && st.length && isSpace(peek()) && !/\n[^\n]*\n/.test(peek())) pop();
    for (let k = made.length - 1; k >= 0; k--) unread(made[k], d);
    if (count > limit) {
      fail(`macros: output over ${limit} tokens`);
      // the rest as it is written
      while (st.length) { const r = pop(); if (depth === 0) emit(r); }
      break;
    }
  }
  return collect ? '' : untokenize(out);
}

/**
 * Where the definition that starts at s[i] (`\newcommand…`, `\def…`, `\let…`) ends, or -1
 * if it does not end (an unclosed brace) within a few thousand characters.
 */
export function definitionEnd(s, i) {
  const m = /^\\(newcommand|renewcommand|providecommand|DeclareMathOperator|[gex]?def|let)(?![A-Za-z])/.exec(s.slice(i, i + 32));
  if (!m) return -1;
  const cap = Math.min(s.length, i + 4000);
  let j = i + m[0].length;
  const ws = () => { while (j < cap && /[ \t\n]/.test(s[j])) j++; };
  const cs = () => {
    const c = /^\\(?:[A-Za-z]+|[\s\S])/.exec(s.slice(j, j + 64));
    if (!c) return false;
    j += c[0].length;
    return true;
  };
  const braced = () => {
    if (s[j] !== '{') return false;
    let level = 0;
    for (; j < cap; j++) {
      if (s[j] === '\\') { j++; continue; }
      if (s[j] === '{') level++;
      else if (s[j] === '}' && --level === 0) { j++; return true; }
    }
    return false;
  };
  const bracket = () => {
    ws();
    if (s[j] !== '[') return;
    let level = 0;
    for (let k = j + 1; k < cap; k++) {
      if (s[k] === '\\') { k++; continue; }
      if (s[k] === '{') level++;
      else if (s[k] === '}') level--;
      else if (s[k] === ']' && level <= 0) { j = k + 1; return; }
    }
  };
  const cmd = m[1];
  ws();
  if (cmd === 'let') {
    if (!cs()) return -1;
    ws();
    if (s[j] === '=') { j++; ws(); }
    if (s[j] === '\\') return cs() ? j : -1;
    return j < s.length ? j + 1 : -1;
  }
  if (cmd.endsWith('def')) {
    if (!cs()) return -1;
    while (j < cap && s[j] !== '{' && s[j] !== '\n') j++;
    return braced() ? j : -1;
  }
  if (s[j] === '*') { j++; ws(); }
  if (s[j] === '{') { if (!braced()) return -1; } else if (!cs()) return -1;
  if (cmd !== 'DeclareMathOperator') {
    bracket();
    bracket();
  }
  ws();
  if (s[j] === '\\') return cs() ? j : -1;
  return braced() ? j : -1;
}

// What closing() last found, by the character it looked for: in `s`, between s[from] and s[to]
// (that character, a newline, or the end) there is neither.
const closed = { '>': { s: null, from: 0, to: 0 }, ']': { s: null, from: 0, to: 0 } };

/** Where the `ch` that closes s[j] is on its line, or -1. An answer stands for the rest of its scan. */
function closing(s, j, ch) {
  const c = closed[ch];
  if (c.s !== s || j < c.from || j >= c.to) {
    let k = j + 1;
    while (k < s.length && s[k] !== ch && s[k] !== '\n') k++;
    Object.assign(c, { s, from: j, to: k });
  }
  return s[c.to] === ch ? c.to : -1;
}

/**
 * Where the LaTeX macro call at s[i] ends, or -1 if s[i] does not start one: where the regular
 * expression \\[A-Za-z@]+\*?(?:<[^>\n]*>)?(?:\[[^\]\n]*\])?(?:BRACED)* matching there ends,
 * BRACED being `braced` (a sticky regular expression for one {group}). But in time linear over
 * the calls of one text: where an overlay or an option was looked for, the answer stands for
 * every later '<' or '[' up to where that scan stopped, so a line of `\foo[\foo[\foo[…` with no
 * ']', or a long one after an unclosed `\foo[`, is not read again to its end from each (#130).
 */
export function macroEnd(s, i, braced) {
  if (s[i] !== '\\') return -1;
  let j = i + 1;
  while (j < s.length && /[A-Za-z@]/.test(s[j])) j++;
  if (j === i + 1) return -1;
  if (s[j] === '*') j++;
  for (const [open, close] of [['<', '>'], ['[', ']']]) {
    if (s[j] !== open) continue;
    const k = closing(s, j, close);
    if (k >= 0) j = k + 1;
  }
  for (braced.lastIndex = j; braced.test(s);) j = braced.lastIndex;
  return j;
}
