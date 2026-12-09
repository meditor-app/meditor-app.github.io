// Vim key bindings (the *vim* setting): a state machine over the text and the cursor, written
// here (no library: see CLAUDE.md). Pure: keys in ('j', 'd', '<Esc>', '<C-r>'…, as
// src/ui/vim.js names a keyboard event), and out the text after them, the selection to show,
// the mode, a message, and what the page must do (undo, save, close the tab, read or write
// the clipboard, ask for a command line). The page applies a command's whole change as one
// edit, so that it is one step of the document's undo history; insert mode is the textarea's
// own typing, which the page groups into one step with the command that began it.
//
// What is here: normal, insert, visual (v, V) and replace (R, r) modes; counts; the motions
// h j k l w W b B e E ge gE 0 ^ $ _ + - | gg G f F t T ; , % { } H M L n N * #, / and ?; the
// operators d c y > < g~ gu gU with motions and the text objects iw aw iW aW, i" a" i' a'
// i` a`, i( a( ib ab i[ a[ i{ a{ iB aB i< a<, ip ap; dd cc yy >> << D C Y x X s S J
// gJ ~ r p P gp gP . u Ctrl+R; registers "a–"z ("A–"Z append), "0, "1–"9, "-, "_, and "+
// "* (the system clipboard); the ex commands :w :q :wq :x :{n} :[range]s :[range]d
// :[range]y :[range]> :[range]< :noh :set (number, ignorecase, smartcase).

/** @typedef {{text: string, linewise: boolean}} Register */

const INCOMPLETE = Symbol('incomplete');
const INVALID = Symbol('invalid');

// ---------------------------------------------------------------- the text

/** Where the line that `p` is on begins. */
export function lineStart(t, p) {
  return p <= 0 ? 0 : t.lastIndexOf('\n', p - 1) + 1;
}

/** Where the line that `p` is on ends (its '\n', or the text's end). */
export function lineEnd(t, p) {
  const e = t.indexOf('\n', p);
  return e < 0 ? t.length : e;
}

/** The line (0-based) that `p` is on. */
export function lineNo(t, p) {
  let n = 0;
  for (let i = t.indexOf('\n'); i >= 0 && i < p; i = t.indexOf('\n', i + 1)) n++;
  return n;
}

/** Where line `n` (0-based; clamped) begins. */
export function lineAt(t, n) {
  let p = 0;
  for (let i = 0; i < n; i++) {
    const e = t.indexOf('\n', p);
    if (e < 0) return p;
    p = e + 1;
  }
  return p;
}

const lineCount = (t) => lineNo(t, t.length) + 1;

/** The first character of the line at `p` that is not a blank. */
function firstNonBlank(t, p) {
  let i = lineStart(t, p);
  const e = lineEnd(t, i);
  while (i < e && (t[i] === ' ' || t[i] === '\t')) i++;
  return i;
}

// Characters, not UTF-16 units: an emoji (a surrogate pair) is one character to step over,
// delete or replace, and the cursor is never between its halves (#117).
const isHighAt = (t, p) => (t.charCodeAt(p) & 0xfc00) === 0xd800 && (t.charCodeAt(p + 1) & 0xfc00) === 0xdc00;
/** `p`, or the start of the character `p` is inside of (the second half of a surrogate pair). */
function charStart(t, p) {
  return p > 0 && p < t.length && isHighAt(t, p - 1) ? p - 1 : p;
}
/** `n` characters on from `p`, not past `lim`. */
function fwd(t, p, n, lim = t.length) {
  for (; n > 0 && p < lim; n--) p += isHighAt(t, p) ? 2 : 1;
  return Math.min(p, lim);
}
/** `n` characters back from `p`, not before `lim`. */
function bwd(t, p, n, lim = 0) {
  for (; n > 0 && p > lim; n--) p = charStart(t, p - 1);
  return Math.max(p, lim);
}
/** The number of characters in [a, b). */
function chars(t, a, b) {
  let n = 0;
  for (let p = a; p < b; n++) p = fwd(t, p, 1);
  return n;
}

/** `p` moved where a normal-mode cursor may be: on a character, not on a line's end (unless the line is empty). */
function clampCursor(t, p) {
  p = Math.max(0, Math.min(p, t.length));
  const s = lineStart(t, p);
  const e = lineEnd(t, p);
  return charStart(t, p >= e && e > s ? e - 1 : p);
}

const WORD = /[\p{L}\p{N}_]/u;
const BLANK = /\s/;

/** A character's class for the word motions: 0 blank, 1 punctuation, 2 a word's (W, B, E: all non-blank 2). */
function cls(ch, big) {
  if (ch === undefined || BLANK.test(ch)) return 0;
  if (big) return 2;
  return WORD.test(ch) ? 2 : 1;
}

/** `w`: the start of the next word (an empty line counts as one). */
function wordForward(t, p, big) {
  const n = t.length;
  if (p >= n) return n;
  const c = cls(t[p], big);
  if (c) while (p < n && cls(t[p], big) === c) p++;
  while (p < n && cls(t[p], big) === 0) {
    if (t[p] === '\n') {
      p++;
      if (p < n && t[p] === '\n') return p;
      continue;
    }
    p++;
  }
  return p;
}

/** `e`: the end of this word, or of the next. */
function wordEnd(t, p, big) {
  const n = t.length;
  p++;
  while (p < n && cls(t[p], big) === 0) p++;
  if (p >= n) return Math.max(0, n - 1);
  const c = cls(t[p], big);
  while (p + 1 < n && cls(t[p + 1], big) === c) p++;
  return p;
}

/** `b`: the start of this word, or of the one before (an empty line counts as one). */
function wordBack(t, p, big) {
  if (p <= 0) return 0;
  p--;
  while (p > 0 && cls(t[p], big) === 0) {
    if (t[p] === '\n' && t[p - 1] === '\n') return p;
    p--;
  }
  const c = cls(t[p], big);
  if (!c) return p;
  while (p > 0 && cls(t[p - 1], big) === c) p--;
  return p;
}

/** `ge`: the end of the word before. */
function wordEndBack(t, p, big) {
  const c = cls(t[p], big);
  if (c) while (p > 0 && cls(t[p - 1], big) === c) p--;
  p--;
  while (p > 0 && cls(t[p], big) === 0) {
    if (t[p] === '\n' && t[p - 1] === '\n') return p;
    p--;
  }
  return Math.max(0, p);
}

const PAIRS = { '(': ')', '[': ']', '{': '}', '<': '>' };
const CLOSERS = { ')': '(', ']': '[', '}': '{', '>': '<' };

/** The bracket matching the one at `p` (of ()[]{}), or -1. */
function matchBracket(t, p) {
  const ch = t[p];
  const open = PAIRS[ch] && ch !== '<' ? ch : CLOSERS[ch] && ch !== '>' ? CLOSERS[ch] : null;
  if (!open) return -1;
  const close = PAIRS[open];
  const dir = ch === open ? 1 : -1;
  let depth = 0;
  for (let i = p; i >= 0 && i < t.length; i += dir) {
    if (t[i] === open) depth += dir;
    else if (t[i] === close) depth -= dir;
    if (depth === 0) return i;
  }
  return -1;
}

const isBlankLine = (t, l) => {
  const s = lineAt(t, l);
  return /^[ \t]*$/.test(t.slice(s, lineEnd(t, s)));
};
const isEmptyLine = (t, s) => (s === t.length || t[s] === '\n') && (s === 0 || t[s - 1] === '\n');

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/**
 * A search pattern as a JavaScript regular expression: the pattern is one (as in the find
 * bar's .* mode), with Vim's \< and \> (word boundaries) and \c, \C (ignore case, or not).
 */
export function searchRegExp(pat, { ignorecase = false, smartcase = false } = {}, flags = 'g') {
  let icase = ignorecase && !(smartcase && /[A-Z]/.test(pat.replace(/\\./g, '')));
  // One pass over the escapes, so that an escaped backslash (`\\cite`) is not read as \c.
  let lower = false, upper = false, unicode = false;
  const W = '[\\p{L}\\p{N}_]';
  const src = pat.replace(/\\[\s\S]/g, (e) => {
    if (e === '\\c') return (lower = true), '';
    if (e === '\\C') return (upper = true), '';
    if (e === '\\<') return (unicode = true), `(?<!${W})(?=${W})`;
    if (e === '\\>') return (unicode = true), `(?<=${W})(?!${W})`;
    return e;
  });
  if (lower) icase = true;
  else if (upper) icase = false;
  const f = flags + (icase ? 'i' : '') + 'm' + (unicode ? 'u' : '');
  try {
    return new RegExp(src, f);
  } catch {
    try {
      return new RegExp(escapeRegExp(pat.replace(/\\[\s\S]/g, (e) => (e === '\\c' || e === '\\C' ? '' : e))), f.replace('u', ''));
    } catch {
      return null;
    }
  }
}

/** The next match of `re` after `p` (before, `back`), wrapping around: {start, end, wrapped} or null. */
function searchFrom(t, re, p, back) {
  re.lastIndex = 0;
  const all = [];
  for (let m; (m = re.exec(t)) && all.length < 1e6;) {
    all.push([m.index, m.index + m[0].length]);
    if (!m[0].length) re.lastIndex++;
  }
  if (!all.length) return null;
  if (!back) {
    const hit = all.find(([s]) => s > p);
    return hit ? { start: hit[0], end: hit[1], wrapped: false } : { start: all[0][0], end: all[0][1], wrapped: true };
  }
  const hit = all.findLast(([s]) => s < p);
  return hit ? { start: hit[0], end: hit[1], wrapped: false } : { start: all.at(-1)[0], end: all.at(-1)[1], wrapped: true };
}

/** A `:s` replacement in Vim's terms: & and \0 the match, \1–\9 groups, \r and \n a line break, \t a tab, \u \l \U \L \E case. */
export function expandReplacement(rep, m) {
  let out = '';
  let mode = ''; // 'U' or 'L' until \E
  let once = ''; // 'u' or 'l' for the next character
  const put = (s) => {
    for (const ch of s) {
      let c = mode === 'U' ? ch.toUpperCase() : mode === 'L' ? ch.toLowerCase() : ch;
      if (once) {
        c = once === 'u' ? c.toUpperCase() : c.toLowerCase();
        once = '';
      }
      out += c;
    }
  };
  for (let i = 0; i < rep.length; i++) {
    const ch = rep[i];
    if (ch === '&') put(m[0]);
    else if (ch === '\\' && i + 1 < rep.length) {
      const nx = rep[++i];
      if (/[0-9]/.test(nx)) put(m[Number(nx)] ?? '');
      else if (nx === 'r' || nx === 'n') out += '\n';
      else if (nx === 't') out += '\t';
      else if (nx === 'u' || nx === 'l') once = nx;
      else if (nx === 'U' || nx === 'L') mode = nx;
      else if (nx === 'E' || nx === 'e') mode = '';
      else put(nx);
    } else put(ch);
  }
  return out;
}

// ---------------------------------------------------------------- the machine

const OPERATORS = new Set(['d', 'c', 'y', '>', '<', 'g~', 'gu', 'gU']);
const isDigit = (k) => k.length === 1 && k >= '0' && k <= '9';
const isChar = (k) => typeof k === 'string' && (k.length === 1 || [...k].length === 1);

export class Vim {
  /** `opts.indent`: what > and < shift a line by (a string, or a function giving one; '  ' if not given). */
  constructor(opts = {}) {
    this.opts = { indent: '  ', ignorecase: false, smartcase: false, ...opts };
    this.text = '';
    this.mode = 'normal'; // 'normal', 'insert', 'visual', 'vline', 'replace'
    this.cursor = 0;
    this.anchor = 0; // visual mode's other end
    this.want = 0; // the column j and k aim for (Infinity: the line's end)
    this.keys = []; // an unfinished command
    /** @type {Map<string, Register>} */ this.regs = new Map();
    this.lastFind = null; // {cmd: 'f'|'F'|'t'|'T', ch}
    this.lastSearch = null; // {pat, back}
    this.lastChange = null; // {keys, count, insert, replace, visual}
    this.lastVisual = null; // {mode, anchor, cursor}
    this.ins = null; // the insert (or replace) mode under way
    this.prompt = null; // the command line asked for
    this.view = null; // {first, last}: the lines in sight (H, M, L, Ctrl+D, Ctrl+U)
    this.pendingPut = null; // a put from the clipboard, waiting for its text
    this.lastSub = null; // the last :s, {pat, rep}
    this.lastInsert = null; // where insert mode was last left (gi)
    this.replaying = false; // . is replaying a change
    this.replayingClipboard = false; // a put waiting for the clipboard is done
    this.out = {};
  }

  // ------------------------------------------------ the page's side

  /** The text or the selection changed outside: `start`–`end` selected (`dir` 'backward': the caret at start). */
  sync(text, start, end = start, dir = 'forward') {
    this.text = text;
    this.keys = [];
    const n = text.length;
    start = Math.max(0, Math.min(start, n));
    end = Math.max(start, Math.min(end, n));
    if (this.mode === 'insert' || this.mode === 'replace') {
      this.cursor = dir === 'backward' ? start : end;
      return;
    }
    if (end - start > 1 || (end - start === 1 && this.mode === 'visual')) {
      // a selection (made with the mouse, Ctrl+A, the find bar): visual mode, as it is
      this.mode = 'visual';
      [this.anchor, this.cursor] = dir === 'backward' ? [end - 1, start] : [start, end - 1];
    } else {
      this.mode = 'normal';
      this.cursor = clampCursor(text, start);
    }
    this.want = this.col(this.cursor);
  }

  /** The selection to show: [start, end, direction]. */
  selection() {
    const t = this.text;
    const n = t.length;
    const c = this.cursor;
    if (this.mode === 'insert') return [c, c, 'none'];
    if (this.mode === 'visual' || this.mode === 'vline') {
      const [s, e] = this.visualRange();
      return [s, e, c < this.anchor ? 'backward' : 'forward'];
    }
    // normal, replace: the character under the cursor (a block)
    return c < n ? [c, fwd(t, c, 1), 'backward'] : [c, c, 'none'];
  }

  /** What the mode line says: the mode, and the keys of a command not finished. */
  status() {
    const label = { insert: '-- INSERT --', visual: '-- VISUAL --', vline: '-- VISUAL LINE --', replace: '-- REPLACE --' }[this.mode] || '';
    return { label, keys: this.keys.join('') };
  }

  /** A key typed in normal, visual or replace mode (insert mode's are the textarea's, but <Esc>: see endInsert). */
  key(k) {
    this.begin();
    this.pendingPut = null; // (anything typed while the clipboard is read cancels its put)
    if (this.mode === 'replace') this.replaceKey(k);
    else if (this.mode === 'insert') {
      if (k === '<Esc>' || k === '<C-[>' || k === '<C-c>') this.finishInsert(this.text, this.cursor);
    } else {
      this.keys.push(k);
      let r;
      try {
        r = this.mode === 'normal' ? this.normal(this.keys) : this.visual(this.keys);
      } catch (e) {
        if (e !== INVALID) throw e;
        r = INVALID;
      }
      if (r !== INCOMPLETE) this.keys = [];
    }
    return this.result();
  }

  /** Insert mode is left (Esc): the text and caret as typing left them. */
  endInsert(text, caret) {
    this.begin();
    this.pendingPut = null;
    this.text = text;
    this.finishInsert(text, caret);
    return this.result();
  }

  /** The command line was entered (`line`: what was typed after ':', '/' or '?'). */
  submit(line) {
    this.begin();
    this.pendingPut = null;
    const p = this.prompt;
    this.prompt = null;
    if (p) {
      try {
        if (p.kind === ':') this.ex(line);
        else this.searchCommand(p, line);
      } catch (e) {
        if (e !== INVALID) throw e;
      }
    }
    return this.result();
  }

  /** The command line was left without entering it. */
  cancel() {
    this.begin();
    this.pendingPut = null;
    this.prompt = null;
    return this.result();
  }

  /**
   * The clipboard's text, read for a put from "+ or "* (null: it could not be read). The put
   * is done only if nothing else was typed meanwhile (a permission prompt or a Paste button
   * can keep the read waiting): it would go into a text that has moved on.
   */
  clipboard(text) {
    this.begin();
    let p = this.pendingPut;
    this.pendingPut = null;
    if (this.mode === 'insert' || this.mode === 'replace') p = null;
    if (text != null) this.regs.set('+', { text, linewise: /\n$/.test(text) && text.length > 1 });
    if (p && this.regs.has('+')) {
      this.replayingClipboard = true;
      try {
        if (p.visual) {
          Object.assign(this, p.visual);
          this.visualPut('+', p.count);
        } else this.put('+', p.count, p.before, p.gp);
      } catch (e) {
        if (e !== INVALID) throw e;
      } finally {
        this.replayingClipboard = false;
      }
    } else if (p) this.out.error = 'the clipboard could not be read';
    return this.result();
  }

  begin() {
    this.out = { before: this.text };
  }

  result() {
    const o = this.out;
    const r = {
      text: this.text,
      changed: this.text !== o.before,
      mode: this.mode,
      sel: this.selection(),
      ...this.status(),
    };
    for (const k of ['msg', 'error', 'cmd', 'clipboard', 'readClipboard', 'prompt', 'begin', 'end', 'scroll', 'jump']) {
      if (o[k] !== undefined) r[k] = o[k];
    }
    return r;
  }

  msg(s) { this.out.msg = s; }

  error(s) {
    this.out.error = s;
    throw INVALID;
  }

  col(p) { return p - lineStart(this.text, p); }

  // ------------------------------------------------ normal mode

  /** Reads a register name and count off the front of `keys`: [i, reg, count] or INCOMPLETE. */
  prefix(keys) {
    let i = 0;
    let reg = null;
    let count = null;
    for (;;) {
      if (keys[i] === '"') {
        if (i + 1 >= keys.length) return INCOMPLETE;
        reg = keys[i + 1];
        if (!/^[a-zA-Z0-9"+*_\-]$/.test(reg)) throw INVALID;
        i += 2;
        continue;
      }
      if (isDigit(keys[i] || '') && (keys[i] !== '0' || count !== null)) {
        count = (count || 0) * 10 + Number(keys[i]);
        i++;
        continue;
      }
      break;
    }
    if (i >= keys.length) return INCOMPLETE;
    return [i, reg, count];
  }

  normal(keys) {
    const pre = this.prefix(keys);
    if (pre === INCOMPLETE) return INCOMPLETE;
    let [i, reg, count] = pre;
    const k = keys[i];
    const n1 = count || 1;
    const rest = keys.slice(i);
    const t = this.text;
    const c = this.cursor;
    const change = (extra = {}) => {
      if (!this.replaying) this.lastChange = { keys: rest, count, reg, insert: null, ...extra };
    };

    // operators
    let op = null;
    let j = i;
    if (k === 'g') {
      if (keys.length <= i + 1) return INCOMPLETE;
      if (OPERATORS.has('g' + keys[i + 1])) {
        op = 'g' + keys[i + 1];
        j = i + 2;
      }
    } else if (OPERATORS.has(k)) {
      op = k;
      j = i + 1;
    }
    if (op) {
      const opEnd = j;
      let count2 = null;
      while (j < keys.length && isDigit(keys[j]) && (keys[j] !== '0' || count2 !== null)) {
        count2 = (count2 || 0) * 10 + Number(keys[j]);
        j++;
      }
      if (j >= keys.length) return INCOMPLETE;
      const total = count || count2 ? (count || 1) * (count2 || 1) : null;
      // (recorded with one count, d3w as 3dw: a count given to . replaces it, as in Vim)
      const opChange = () => change({ keys: [...keys.slice(i, opEnd), ...keys.slice(j)], count: total });
      const m = keys[j];
      // dd, cc, yy, >>, <<, g~~, guu, gUU (and g~g~, gugu, gUgU)
      if (op.length === 2 && m === 'g' && j + 1 >= keys.length) return INCOMPLETE;
      if (m === op.at(-1) || (op.length === 2 && m === 'g' && keys[j + 1] === op[1])) {
        const l = lineNo(t, c);
        const l2 = Math.min(lineCount(t) - 1, l + (total || 1) - 1);
        this.operate(op, { linewise: true, l1: l, l2 }, reg, total);
        if (op !== 'y') opChange();
        return true;
      }
      // a text object
      if (m === 'i' || m === 'a') {
        if (j + 1 >= keys.length) return INCOMPLETE;
        const r = this.textObject(keys[j + 1], m === 'a', total || 1);
        if (!r) throw INVALID;
        this.operate(op, r, reg, total);
        if (op !== 'y') opChange();
        return true;
      }
      if (m === '/' || m === '?') {
        this.prompt = { kind: m, count: total, op, reg };
        this.out.prompt = { kind: m, init: '' };
        return true;
      }
      const mv = this.motionKeys(keys, j);
      if (mv === INCOMPLETE) return INCOMPLETE;
      const r = this.motion(mv, total, op);
      if (!r) throw INVALID;
      this.operate(op, this.rangeOf(r), reg, total);
      if (op !== 'y') opChange();
      return true;
    }

    // motions
    if (k === '/' || k === '?') {
      this.prompt = { kind: k, count };
      this.out.prompt = { kind: k, init: '' };
      return true;
    }
    if (k === ':') {
      this.prompt = { kind: ':' };
      this.out.prompt = { kind: ':', init: count ? `.,.+${count - 1}` : '' };
      return true;
    }
    const mv = this.motionKeys(keys, i);
    if (mv === INCOMPLETE) return INCOMPLETE;
    if (mv !== INVALID) {
      const r = this.motion(mv, count, null);
      if (!r) throw INVALID;
      this.moveTo(r);
      return true;
    }

    switch (k) {
      case 'i': case 'a': case 'I': case 'A': case 'o': case 'O': {
        let p = c;
        if (k === 'a') p = c < lineEnd(t, c) ? c + 1 : c;
        else if (k === 'I') p = firstNonBlank(t, c);
        else if (k === 'A') p = lineEnd(t, c);
        change();
        if (k === 'o' || k === 'O') {
          const at = k === 'o' ? lineEnd(t, c) : lineStart(t, c);
          const indent = t.slice(lineStart(t, c), firstNonBlank(t, c));
          this.edit(at, at, k === 'o' ? '\n' + indent : indent + '\n');
          p = k === 'o' ? at + 1 + indent.length : at + indent.length;
        }
        this.startInsert(p, n1, k);
        return true;
      }
      case 'x': case '<Del>': case 'X': {
        const s = lineStart(t, c);
        const e = lineEnd(t, c);
        const r = k === 'X' ? { start: bwd(t, c, n1, s), end: c } : { start: c, end: fwd(t, c, n1, e) };
        if (r.start === r.end) throw INVALID;
        this.operate('d', r, reg, count);
        change();
        return true;
      }
      case 's':
        this.operate('c', { start: c, end: fwd(t, c, n1, lineEnd(t, c)) }, reg, count);
        change();
        return true;
      case 'S': {
        const l = lineNo(t, c);
        this.operate('c', { linewise: true, l1: l, l2: Math.min(lineCount(t) - 1, l + n1 - 1) }, reg, count);
        change();
        return true;
      }
      case 'D': case 'C': {
        const l = lineNo(t, c) + n1 - 1;
        const e = lineEnd(t, lineAt(t, Math.min(l, lineCount(t) - 1)));
        this.operate(k === 'D' ? 'd' : 'c', { start: c, end: e }, reg, count);
        change();
        return true;
      }
      case 'Y': {
        const l = lineNo(t, c);
        this.operate('y', { linewise: true, l1: l, l2: Math.min(lineCount(t) - 1, l + n1 - 1) }, reg, count);
        return true;
      }
      case 'p': case 'P':
        change();
        this.put(reg, n1, k === 'P', false);
        return true;
      case 'J':
        this.join(Math.max(2, n1), true);
        change();
        return true;
      case '~': {
        const e = fwd(t, c, n1, lineEnd(t, c));
        if (e === c) throw INVALID;
        this.edit(c, e, swapCase(t.slice(c, e)));
        this.cursor = clampCursor(this.text, e);
        change();
        return true;
      }
      case 'r': {
        if (i + 1 >= keys.length) return INCOMPLETE;
        let ch = keys[i + 1];
        if (ch === '<CR>') ch = '\n';
        if (!isChar(ch)) throw INVALID;
        const e = fwd(t, c, n1, lineEnd(t, c));
        if (chars(t, c, e) < n1) throw INVALID;
        if (ch === '\n') {
          this.edit(c, e, '\n');
          this.cursor = c + 1;
        } else {
          this.edit(c, e, ch.repeat(n1));
          this.cursor = c + ch.length * (n1 - 1);
        }
        change({ keys: keys.slice(i, i + 2) });
        return true;
      }
      case 'R':
        change();
        this.mode = 'replace';
        this.ins = { start: c, typed: '', replaced: [], count: n1, kind: 'R' };
        this.out.begin = true;
        return true;
      case 'v': case 'V':
        this.mode = k === 'v' ? 'visual' : 'vline';
        this.anchor = c;
        return true;
      case 'u':
        this.out.cmd = { name: 'undo', count: n1 };
        return true;
      case '<C-r>':
        this.out.cmd = { name: 'redo', count: n1 };
        return true;
      case '.':
        this.repeat(count);
        return true;
      case '<C-d>': case '<C-u>': {
        const half = this.view ? Math.max(1, Math.floor((this.view.last - this.view.first + 1) / 2)) : 10;
        const l = lineNo(t, c);
        const to = Math.max(0, Math.min(lineCount(t) - 1, l + (k === '<C-d>' ? 1 : -1) * (count || half)));
        this.cursor = firstNonBlank(this.text, lineAt(t, to));
        this.want = this.col(this.cursor);
        this.out.scroll = k === '<C-d>' ? 'halfdown' : 'halfup';
        return true;
      }
      case 'z': {
        if (i + 1 >= keys.length) return INCOMPLETE;
        const z = { z: 'center', '.': 'center', t: 'top', '<CR>': 'top', b: 'bottom', '-': 'bottom' }[keys[i + 1]];
        if (!z) throw INVALID;
        this.out.scroll = z;
        return true;
      }
      case 'g': {
        if (i + 1 >= keys.length) return INCOMPLETE;
        const g = keys[i + 1];
        if (g === 'J') {
          this.join(Math.max(2, n1), false);
          change();
          return true;
        }
        if (g === 'p' || g === 'P') {
          change();
          this.put(reg, n1, g === 'P', true);
          return true;
        }
        if (g === 'v') {
          if (!this.lastVisual) throw INVALID;
          Object.assign(this, this.lastVisual);
          this.anchor = Math.min(this.anchor, t.length);
          this.cursor = Math.min(this.cursor, t.length);
          return true;
        }
        if (g === 'i') {
          this.startInsert(this.lastInsert ?? c, n1, 'gi');
          return true;
        }
        throw INVALID;
      }
      case '<Esc>': case '<C-[>': case '<C-c>':
        return true;
      default:
        throw INVALID;
    }
  }

  /** The keys of a motion at `keys[i]`: an object naming it, INCOMPLETE, or INVALID (not a motion). */
  motionKeys(keys, i) {
    const k = keys[i];
    if (k === undefined) return INCOMPLETE;
    if ('fFtT'.includes(k) && k.length === 1) {
      if (i + 1 >= keys.length) return INCOMPLETE;
      if (!isChar(keys[i + 1])) throw INVALID;
      return { m: k, ch: keys[i + 1] };
    }
    if (k === 'g') {
      if (i + 1 >= keys.length) return INCOMPLETE;
      const g = keys[i + 1];
      if (['g', 'e', 'E', '_', 'j', 'k', '0', '^', '$', 'm', '<Down>', '<Up>'].includes(g)) return { m: 'g' + g };
      return INVALID;
    }
    if (k.startsWith('\u0000')) return { m: k[1], pat: k.slice(2) }; // a search, as `.` replays it
    const ALIAS = {
      '<Left>': 'h', '<BS>': 'h', '<C-h>': 'h', '<Right>': 'l', ' ': 'l', '<Down>': 'j', '<C-n>': 'j', '<C-j>': 'j',
      '<Up>': 'k', '<C-p>': 'k', '<Home>': '0', '<End>': '$', '<CR>': '+',
    };
    const m = ALIAS[k] || k;
    if ('hjklwWbBeE0^$_+-|GHML{}%;,nN*#'.includes(m) && m.length === 1) return { m };
    return INVALID;
  }

  /**
   * Where motion `mv` goes from the cursor, `count` times: {pos, linewise, inclusive} (and
   * `want`, the column j and k aim for after it), or null when it cannot go.
   */
  motion(mv, count, op) {
    const t = this.text;
    const n = t.length;
    const c = this.cursor;
    const n1 = count || 1;
    const line = () => lineNo(t, c);
    const toLine = (l) => {
      const s = lineAt(t, Math.max(0, Math.min(l, lineCount(t) - 1)));
      const e = lineEnd(t, s);
      const last = Math.max(s, e - 1);
      const pos = this.want === Infinity ? (this.mode === 'normal' || op ? last : e) : Math.min(s + this.want, last);
      return { pos, linewise: true, keepWant: true };
    };
    switch (mv.m) {
      case 'h': {
        const s = lineStart(t, c);
        if (c === s) return op ? null : { pos: c };
        return { pos: bwd(t, c, n1, s) };
      }
      case 'l': {
        const e = lineEnd(t, c);
        if (op) return c >= e ? null : { pos: fwd(t, c, n1, e) };
        return { pos: charStart(t, Math.min(Math.max(lineStart(t, c), e - 1), fwd(t, c, n1, e))) };
      }
      case 'j': case 'gj': case 'g<Down>': {
        const l = line();
        if (op && l + n1 > lineCount(t) - 1) return null;
        return toLine(l + n1);
      }
      case 'k': case 'gk': case 'g<Up>': {
        const l = line();
        if (op && l - n1 < 0) return null;
        return toLine(l - n1);
      }
      case '0': case 'g0': return { pos: lineStart(t, c), want: 0 };
      case '^': case 'g^': return { pos: firstNonBlank(t, c) };
      case '$': case 'g$': {
        const s = lineAt(t, Math.min(line() + n1 - 1, lineCount(t) - 1));
        const e = lineEnd(t, s);
        if (op) return e > s ? { pos: e - 1, inclusive: true } : { pos: s };
        return { pos: this.mode === 'normal' ? Math.max(s, e - 1) : e, want: Infinity };
      }
      case 'gm': {
        const s = lineStart(t, c);
        return { pos: Math.min(s + 40, Math.max(s, lineEnd(t, c) - 1)) };
      }
      case '_': case 'g_': {
        const s = lineAt(t, Math.min(line() + n1 - 1, lineCount(t) - 1));
        if (mv.m === 'g_') {
          let e = lineEnd(t, s);
          while (e > s && /[ \t]/.test(t[e - 1])) e--;
          return { pos: Math.max(s, e - 1), inclusive: true };
        }
        return { pos: firstNonBlank(t, s), linewise: true };
      }
      case '+': case '-': {
        const l = line() + (mv.m === '+' ? n1 : -n1);
        if (l < 0 || l > lineCount(t) - 1) return op ? null : { pos: c };
        return { pos: firstNonBlank(t, lineAt(t, l)), linewise: true };
      }
      case '|': {
        const s = lineStart(t, c);
        return { pos: Math.min(s + n1 - 1, Math.max(s, lineEnd(t, c) - 1)), want: n1 - 1 };
      }
      case 'G': case 'gg': {
        const l = count ? count - 1 : mv.m === 'G' ? lineCount(t) - 1 : 0;
        return { pos: firstNonBlank(t, lineAt(t, l)), linewise: true, jump: true };
      }
      case 'w': case 'W': {
        const big = mv.m === 'W';
        // cw, cW on a word: to its end (as ce)
        if (op === 'c' && cls(t[c], big)) {
          let p = c;
          for (let k = 0; k < n1; k++) p = k === 0 && cls(t[p + 1], big) !== cls(t[p], big) ? p : wordEnd(t, p, big);
          return { pos: p, inclusive: true };
        }
        let p = c;
        let prev = c;
        for (let k = 0; k < n1; k++) {
          prev = p;
          p = wordForward(t, p, big);
        }
        // with an operator, the last word's end: not the next line's first word
        if (op && p > lineEnd(t, prev) && lineEnd(t, prev) > prev) {
          p = lineEnd(t, prev);
        }
        if (!op) p = Math.min(p, Math.max(0, n - 1));
        if (!op && p === c) return null;
        return { pos: p };
      }
      case 'b': case 'B': {
        let p = c;
        for (let k = 0; k < n1; k++) p = wordBack(t, p, mv.m === 'B');
        return { pos: p };
      }
      case 'e': case 'E': {
        let p = c;
        for (let k = 0; k < n1; k++) p = wordEnd(t, p, mv.m === 'E');
        return { pos: p, inclusive: true };
      }
      case 'ge': case 'gE': {
        let p = c;
        for (let k = 0; k < n1; k++) p = wordEndBack(t, p, mv.m === 'gE');
        return { pos: p, inclusive: true };
      }
      case 'f': case 'F': case 't': case 'T':
        this.lastFind = { cmd: mv.m, ch: mv.ch };
        return this.find(mv.m, mv.ch, n1, false);
      case ';': case ',': {
        if (!this.lastFind) return null;
        let cmd = this.lastFind.cmd;
        if (mv.m === ',') cmd = { f: 'F', F: 'f', t: 'T', T: 't' }[cmd];
        return this.find(cmd, this.lastFind.ch, n1, true);
      }
      case '%': {
        if (count) {
          const l = Math.floor((count * lineCount(t) + 99) / 100) - 1;
          return { pos: firstNonBlank(t, lineAt(t, l)), linewise: true };
        }
        const e = lineEnd(t, c);
        let p = c;
        while (p < e && !'()[]{}'.includes(t[p])) p++;
        if (p >= e) return null;
        const q = matchBracket(t, p);
        return q < 0 ? null : { pos: q, inclusive: true, jump: true };
      }
      case '}': case '{': {
        let s = lineStart(t, c);
        for (let k = 0; k < n1; k++) {
          if (mv.m === '}') {
            while (s < n && isEmptyLine(t, s)) s = lineEnd(t, s) + 1;
            while (s < n && !isEmptyLine(t, s)) s = lineEnd(t, s) + 1;
            if (s >= n) {
              s = n;
              break;
            }
          } else {
            while (s > 0 && isEmptyLine(t, s)) s = lineStart(t, s - 1);
            while (s > 0 && !isEmptyLine(t, s)) s = lineStart(t, s - 1);
          }
        }
        if (mv.m === '}' && s >= n && !op) s = Math.max(0, n - 1);
        return { pos: Math.min(s, n) };
      }
      case 'H': case 'M': case 'L': {
        const v = this.view || { first: line(), last: line() };
        const l = mv.m === 'H' ? v.first + n1 - 1 : mv.m === 'L' ? v.last - n1 + 1 : Math.floor((v.first + v.last) / 2);
        return { pos: firstNonBlank(t, lineAt(t, Math.max(v.first, Math.min(v.last, l)))), linewise: true };
      }
      case 'n': case 'N': {
        if (!this.lastSearch) {
          this.out.error = 'no previous search';
          return null;
        }
        const back = this.lastSearch.back !== (mv.m === 'N');
        return this.searchMotion(this.lastSearch.pat, back, n1);
      }
      case '*': case '#': {
        const e = lineEnd(t, c);
        let s = c;
        while (s < e && !WORD.test(t[s])) s++;
        if (s >= e) {
          this.out.error = 'no word under the cursor';
          return null;
        }
        while (s > 0 && WORD.test(t[s - 1])) s--;
        let w = s;
        while (w < n && WORD.test(t[w])) w++;
        const pat = `\\<${escapeRegExp(t.slice(s, w))}\\>`;
        this.lastSearch = { pat, back: mv.m === '#' };
        // (from the word's start, so that # does not stop at it)
        const was = this.cursor;
        this.cursor = s;
        const r = this.searchMotion(pat, mv.m === '#', n1);
        this.cursor = was;
        return r;
      }
      case '/': case '?':
        this.lastSearch = { pat: mv.pat, back: mv.m === '?' };
        return this.searchMotion(mv.pat, mv.m === '?', n1);
      default:
        return null;
    }
  }

  find(cmd, ch, count, repeat) {
    const t = this.text;
    const c = this.cursor;
    const s = lineStart(t, c);
    const e = lineEnd(t, c);
    let p = c;
    for (let k = 0; k < count; k++) {
      if (cmd === 'f' || cmd === 't') {
        // (t repeated with ; must not stay put before the same character)
        const from = cmd === 't' && repeat && k === 0 && t[p + 1] === ch ? p + 2 : p + 1;
        const q = t.indexOf(ch, from);
        if (q < 0 || q >= e) return null;
        p = q;
      } else {
        const from = cmd === 'T' && repeat && k === 0 && t[p - 1] === ch ? p - 2 : p - 1;
        if (from < s) return null;
        const q = t.lastIndexOf(ch, from);
        if (q < s) return null;
        p = q;
      }
    }
    if (cmd === 't') p--;
    if (cmd === 'T') p++;
    return { pos: p, inclusive: cmd === 'f' || cmd === 't' };
  }

  searchMotion(pat, back, count) {
    const re = searchRegExp(pat, this.opts);
    if (!re) {
      this.out.error = `bad pattern: ${pat}`;
      return null;
    }
    let p = this.cursor;
    let wrapped = false;
    for (let k = 0; k < count; k++) {
      const m = searchFrom(this.text, re, p, back);
      if (!m) {
        this.out.error = `pattern not found: ${pat}`;
        return null;
      }
      wrapped ||= m.wrapped;
      p = m.start;
    }
    this.out.msg = wrapped ? (back ? 'search hit TOP, continuing at BOTTOM' : 'search hit BOTTOM, continuing at TOP') : `${back ? '?' : '/'}${pat}`;
    return { pos: p, jump: true };
  }

  /** A motion's result as the range an operator acts on. */
  rangeOf(r) {
    const t = this.text;
    const c = this.cursor;
    if (r.linewise) {
      const a = lineNo(t, c);
      const b = lineNo(t, r.pos);
      return { linewise: true, l1: Math.min(a, b), l2: Math.max(a, b), move: r.pos };
    }
    let start = Math.min(c, r.pos);
    let end = Math.max(c, r.pos);
    if (r.inclusive) end = Math.min(t.length, end + 1);
    else if (end > start && end === lineStart(t, end) && lineNo(t, end) > lineNo(t, start)) {
      // an exclusive motion ending at a line's start: the line before's end (or, from the
      // line's first non-blank, whole lines)
      if (start <= firstNonBlank(t, start)) {
        return { linewise: true, l1: lineNo(t, start), l2: lineNo(t, end) - 1 };
      }
      end--;
    }
    return { start, end };
  }

  /** The cursor goes where motion result `r` says (in visual mode, the selection's moving end). */
  moveTo(r) {
    const t = this.text;
    this.cursor = this.mode === 'normal' ? clampCursor(t, r.pos) : charStart(t, Math.max(0, Math.min(r.pos, t.length)));
    if (r.want !== undefined) this.want = r.want;
    else if (!r.keepWant) this.want = this.col(this.cursor);
    if (r.jump) this.out.jump = true;
  }

  // ------------------------------------------------ text objects

  textObject(k, around, count) {
    const t = this.text;
    const c = this.cursor;
    switch (k) {
      case 'w': case 'W': return this.wordObject(around, count, k === 'W');
      case '"': case "'": case '`': return this.quoteObject(k, around);
      case '(': case ')': case 'b': return this.bracketObject('(', ')', around, count);
      case '[': case ']': return this.bracketObject('[', ']', around, count);
      case '{': case '}': case 'B': return this.bracketObject('{', '}', around, count);
      case '<': case '>': return this.bracketObject('<', '>', around, count);
      case 'p': {
        const N = lineCount(t);
        const l = lineNo(t, c);
        const b = isBlankLine(t, l);
        let s = l;
        while (s > 0 && isBlankLine(t, s - 1) === b) s--;
        let e = l;
        for (let k2 = 0; k2 < count; k2++) {
          if (k2 > 0) {
            if (e + 1 >= N) break;
            e++;
          }
          const cur = isBlankLine(t, e);
          while (e + 1 < N && isBlankLine(t, e + 1) === cur) e++;
          if (around) {
            if (e + 1 < N) {
              e++;
              const c2 = isBlankLine(t, e);
              while (e + 1 < N && isBlankLine(t, e + 1) === c2) e++;
            } else if (!b) {
              while (s > 0 && isBlankLine(t, s - 1)) s--;
            }
          }
        }
        return { linewise: true, l1: s, l2: e };
      }
      default:
        return null;
    }
  }

  /** iw, aw (`around`), iW, aW in a visual selection already made: it grows by `count` more. */
  growByWord(around, count, big) {
    const t = this.text;
    const back = this.cursor < this.anchor;
    const from = back ? (this.cursor > 0 ? bwd(t, this.cursor, 1) : -1) : fwd(t, this.cursor, 1);
    if (from < 0 || from >= t.length || t[from] === '\n') return;
    const c = this.cursor;
    this.cursor = from;
    let r;
    try {
      r = this.wordObject(around, count, big);
    } finally {
      this.cursor = c;
    }
    if (!r || r.end <= r.start) return;
    if (!back) {
      this.cursor = charStart(t, r.end - 1);
      return;
    }
    let start = r.start;
    // aw on the blanks before: the word before them too
    if (around && cls(t[from], big) === 0) {
      const L = lineStart(t, start);
      const k = start > L ? cls(t[start - 1], big) : 0;
      while (k && start > L && cls(t[start - 1], big) === k) start--;
    }
    this.cursor = start;
  }

  wordObject(around, count, big) {
    const t = this.text;
    const c = this.cursor;
    const L = lineStart(t, c);
    const E = lineEnd(t, c);
    if (L === E) return around ? null : { start: L, end: L };
    const at = Math.min(c, E - 1);
    const kind = (i) => cls(t[i], big);
    let start = at;
    const k0 = kind(at);
    while (start > L && kind(start - 1) === k0) start--;
    let end = at;
    const run = () => {
      const k = kind(end);
      while (end < E && kind(end) === k) end++;
    };
    if (!around) {
      for (let i = 0; i < count && end < E; i++) run();
      return { start, end };
    }
    let trailing = false;
    for (let i = 0; i < count && end < E; i++) {
      if (k0 === 0) {
        run(); // the blanks
        if (end < E) run(); // the word
      } else {
        if (i > 0 && end < E && kind(end) === 0) run();
        run(); // the word
        if (end < E && kind(end) === 0) {
          run();
          trailing = true;
        } else trailing = false;
      }
    }
    if (k0 !== 0 && !trailing) {
      while (start > L && kind(start - 1) === 0) start--;
    }
    return { start, end };
  }

  quoteObject(q, around) {
    const t = this.text;
    const c = this.cursor;
    const L = lineStart(t, c);
    const E = lineEnd(t, c);
    const qs = [];
    for (let i = L; i < E; i++) if (t[i] === q && t[i - 1] !== '\\') qs.push(i);
    let open = -1;
    let close = -1;
    const on = qs.indexOf(c);
    if (on >= 0) {
      [open, close] = on % 2 === 0 ? [qs[on], qs[on + 1]] : [qs[on - 1], qs[on]];
    } else {
      const before = qs.filter((p) => p < c).length;
      [open, close] = before % 2 === 1 ? [qs[before - 1], qs[before]] : [qs[before], qs[before + 1]];
    }
    if (open === undefined || close === undefined || open < 0 || close < 0) return null;
    if (!around) return { start: open + 1, end: close };
    let start = open;
    let end = close + 1;
    if (end < E && /[ \t]/.test(t[end])) {
      while (end < E && /[ \t]/.test(t[end])) end++;
    } else {
      while (start > L && /[ \t]/.test(t[start - 1])) start--;
    }
    return { start, end };
  }

  bracketObject(o, cl, around, count) {
    const t = this.text;
    const c = this.cursor;
    let i = t[c] === cl ? c - 1 : c;
    let depth = 0;
    let need = count;
    let open = -1;
    for (; i >= 0; i--) {
      if (t[i] === cl) depth++;
      else if (t[i] === o) {
        if (depth === 0) {
          if (--need === 0) {
            open = i;
            break;
          }
        } else depth--;
      }
    }
    if (open < 0) return null;
    depth = 0;
    let close = -1;
    for (let j = open + 1; j < t.length; j++) {
      if (t[j] === o) depth++;
      else if (t[j] === cl) {
        if (depth === 0) {
          close = j;
          break;
        }
        depth--;
      }
    }
    if (close < 0) return null;
    if (around) return { start: open, end: close + 1 };
    // the brackets on lines of their own: the lines between, whole
    if (t[open + 1] === '\n' && /^[ \t]*$/.test(t.slice(lineStart(t, close), close))) {
      const l1 = lineNo(t, open) + 1;
      const l2 = lineNo(t, close) - 1;
      if (l2 >= l1) return { linewise: true, l1, l2 };
      return { start: open + 1, end: open + 1 };
    }
    return { start: open + 1, end: close };
  }

  // ------------------------------------------------ operators, edits, registers

  /** Replaces [s, e) with `ins`. */
  edit(s, e, ins) {
    this.text = this.text.slice(0, s) + ins + this.text.slice(e);
  }

  /** Operator `op` on range `r` ({start, end} or {linewise, l1, l2}). */
  operate(op, r, reg, count) {
    const t = this.text;
    let s;
    let e;
    let text;
    if (r.linewise) {
      s = lineAt(t, r.l1);
      e = lineEnd(t, lineAt(t, r.l2));
      text = t.slice(s, e) + '\n';
    } else {
      s = r.start;
      e = r.end;
      text = t.slice(s, e);
    }
    const lines = r.linewise ? r.l2 - r.l1 + 1 : 0;
    switch (op) {
      case 'y': {
        this.setReg(reg, text, !!r.linewise, 'yank');
        if (r.linewise) {
          const l = lineNo(t, this.cursor);
          if (r.l1 < l) {
            const ls = lineAt(t, r.l1);
            this.cursor = clampCursor(t, ls + Math.min(this.col(this.cursor), lineEnd(t, ls) - ls));
          }
          if (lines > 2) this.msg(`${lines} lines yanked`);
        } else {
          this.cursor = clampCursor(t, Math.min(this.cursor, s));
          const nl = text.split('\n').length - 1;
          if (nl > 2) this.msg(`block of ${nl + 1} lines yanked`);
        }
        break;
      }
      case 'd': {
        this.setReg(reg, text, !!r.linewise, 'delete');
        if (r.linewise) {
          // the line break after the lines, or (the last lines) the one before them
          if (e < t.length) e++;
          else if (s > 0) s--;
          this.edit(s, e, '');
          const l = Math.min(r.l1, lineCount(this.text) - 1);
          this.cursor = clampCursor(this.text, firstNonBlank(this.text, lineAt(this.text, l)));
          if (lines > 2) this.msg(`${lines} fewer lines`);
        } else {
          this.edit(s, e, '');
          this.cursor = clampCursor(this.text, s);
        }
        this.want = this.col(this.cursor);
        break;
      }
      case 'c': {
        this.setReg(reg, text, !!r.linewise, 'delete');
        if (r.linewise) {
          const indent = t.slice(s, firstNonBlank(t, s));
          this.edit(s, e, indent);
          this.startInsert(s + indent.length, 1, 'c');
        } else {
          this.edit(s, e, '');
          this.startInsert(s, 1, 'c');
        }
        break;
      }
      case '>': case '<': {
        const l1 = r.linewise ? r.l1 : lineNo(t, s);
        const l2 = r.linewise ? r.l2 : lineNo(t, Math.max(s, e - 1));
        this.shift(l1, l2, op === '<', r.times || 1);
        break;
      }
      case 'g~': case 'gu': case 'gU': {
        const f = op === 'gu' ? (x) => x.toLowerCase() : op === 'gU' ? (x) => x.toUpperCase() : swapCase;
        const body = t.slice(s, e);
        this.edit(s, e, f(body));
        this.cursor = clampCursor(this.text, r.linewise ? Math.min(this.cursor, this.text.length) : s);
        break;
      }
      default:
        throw INVALID;
    }
  }

  shift(l1, l2, left, times) {
    const t = this.text;
    const s = lineAt(t, l1);
    const e = lineEnd(t, lineAt(t, l2));
    const unit = (typeof this.opts.indent === 'function' ? this.opts.indent() : this.opts.indent) || '  ';
    const strip = new RegExp(`^(?:\\t| {1,${unit === '\t' ? 4 : unit.length}})`);
    const body = t.slice(s, e).split('\n').map((l) => {
      for (let i = 0; i < times; i++) l = left ? l.replace(strip, '') : l && unit + l;
      return l;
    }).join('\n');
    this.edit(s, e, body);
    this.cursor = firstNonBlank(this.text, s);
    this.cursor = clampCursor(this.text, this.cursor);
    this.want = this.col(this.cursor);
    const n = l2 - l1 + 1;
    if (n > 2) this.msg(`${n} lines ${left ? '<' : '>'}ed ${times} time${times > 1 ? 's' : ''}`);
  }

  /** J (`spaces`: the next lines' indentation becomes one space) and gJ: `count` lines joined. */
  join(count, spaces) {
    const t = this.text;
    const c = this.cursor;
    const l = lineNo(t, c);
    const last = Math.min(lineCount(t) - 1, l + count - 1);
    if (last === l) throw INVALID;
    const s = lineStart(t, c);
    let p = lineEnd(t, s);
    let out = t.slice(s, p);
    let at = 0;
    for (let k = l; k < last; k++) {
      const ns = p + 1;
      p = lineEnd(t, ns);
      let next = t.slice(ns, p);
      if (spaces) {
        next = next.replace(/^[ \t]+/, '');
        const space = !next || !out || /[ \t]$/.test(out) || next[0] === ')' ? '' : ' ';
        at = space ? out.length : Math.max(0, out.length - (next ? 0 : 1));
        out += space + next;
      } else {
        at = out.length;
        out += next;
      }
    }
    this.edit(s, p, out);
    this.cursor = clampCursor(this.text, s + at);
    this.want = this.col(this.cursor);
  }

  /** Text put in a register: `kind` 'yank' or 'delete' (they fill "0, and "1–"9 or "-). */
  setReg(reg, text, linewise, kind) {
    if (reg === '_') return;
    const v = { text, linewise };
    if (reg && /^[A-Z]$/.test(reg)) {
      const lo = reg.toLowerCase();
      const old = this.regs.get(lo);
      if (old) {
        v.linewise = old.linewise || linewise;
        v.text = old.linewise && !linewise ? old.text + text + '\n' : !old.linewise && linewise ? old.text + '\n' + text : old.text + text;
      }
      reg = lo;
    }
    if (reg === '+' || reg === '*') {
      this.out.clipboard = v.text;
      this.regs.set('+', v);
    } else if (reg && reg !== '"') {
      this.regs.set(reg, v);
    } else if (kind === 'yank') {
      this.regs.set('0', v);
    } else if (linewise || text.includes('\n')) {
      for (let i = 9; i > 1; i--) if (this.regs.has(String(i - 1))) this.regs.set(String(i), this.regs.get(String(i - 1)));
      this.regs.set('1', v);
    } else {
      this.regs.set('-', v);
    }
    this.regs.set('"', v);
  }

  getReg(reg) {
    if (!reg || reg === '"') return this.regs.get('"');
    if (reg === '*') reg = '+';
    return this.regs.get(reg.toLowerCase());
  }

  /** p, P (before), gp, gP (`gp`: the cursor after what was put). */
  put(reg, count, before, gp) {
    if ((reg === '+' || reg === '*') && !this.replayingClipboard) {
      this.pendingPut = { count, before, gp, change: this.lastChange };
      this.out.readClipboard = true;
      return;
    }
    const r = this.getReg(reg);
    if (!r) this.error(`nothing in register ${reg || '"'}`);
    const t = this.text;
    const c = this.cursor;
    if (r.linewise) {
      const body = r.text.repeat(count);
      let at;
      let ins;
      if (before) {
        at = lineStart(t, c);
        ins = body;
      } else {
        const e = lineEnd(t, c);
        if (e < t.length) {
          at = e + 1;
          ins = body;
        } else {
          at = e;
          ins = '\n' + body.slice(0, -1);
        }
      }
      this.edit(at, at, ins);
      const first = before || at !== t.length || ins[0] !== '\n' ? at : at + 1;
      const after = first + body.length;
      this.cursor = clampCursor(this.text, gp ? (after >= this.text.length ? lineStart(this.text, this.text.length) : after) : firstNonBlank(this.text, first));
    } else {
      const body = r.text.repeat(count);
      const at = before || c >= lineEnd(t, c) ? c : c + 1;
      this.edit(at, at, body);
      this.cursor = gp ? at + body.length : clampCursor(this.text, body.includes('\n') ? at : at + body.length - 1);
    }
    this.want = this.col(this.cursor);
  }

  // ------------------------------------------------ insert and replace modes

  startInsert(p, count, kind) {
    this.mode = 'insert';
    this.cursor = p;
    this.ins = { start: p, text: this.text, count, kind };
    this.out.begin = true;
  }

  finishInsert(text, caret) {
    const ins = this.ins;
    this.mode = 'normal';
    this.ins = null;
    if (!ins) {
      this.cursor = clampCursor(text, caret);
      return;
    }
    this.out.end = true;
    // what was typed: at the place insert mode began, if it all was (else the change itself)
    const base = ins.text;
    const tail = base.length - ins.start;
    let typed;
    if (text.length >= base.length && text.startsWith(base.slice(0, ins.start)) && text.endsWith(base.slice(ins.start))) {
      typed = text.slice(ins.start, text.length - tail);
    } else {
      let p = 0;
      while (p < base.length && p < text.length && base[p] === text[p]) p++;
      let s = 0;
      while (s < base.length - p && s < text.length - p && base[base.length - 1 - s] === text[text.length - 1 - s]) s++;
      typed = text.slice(p, text.length - s);
    }
    this.text = text;
    if (ins.count > 1 && typed) {
      const more = (ins.kind === 'o' || ins.kind === 'O' ? '\n' + typed : typed).repeat(ins.count - 1);
      this.edit(caret, caret, more);
      caret += more.length;
    }
    if (this.lastChange && !this.replaying && ins.kind !== 'gi') this.lastChange.insert = typed;
    this.lastInsert = caret;
    const s = lineStart(this.text, caret);
    this.cursor = clampCursor(this.text, caret > s ? caret - 1 : caret);
    this.want = this.col(this.cursor);
  }

  replaceKey(k) {
    const ins = this.ins;
    if (k === '<Esc>' || k === '<C-[>' || k === '<C-c>') {
      this.mode = 'normal';
      this.ins = null;
      this.out.end = true;
      if (this.lastChange && !this.replaying) this.lastChange.replace = ins.typed;
      if (ins.count > 1 && ins.typed) {
        for (let i = 1; i < ins.count; i++) this.overwrite(ins.typed);
      }
      const s = lineStart(this.text, this.cursor);
      this.cursor = clampCursor(this.text, this.cursor > s ? this.cursor - 1 : this.cursor);
      return;
    }
    if (k === '<BS>') {
      if (this.cursor > ins.start && ins.typed) {
        // the character it replaced back (or nothing, where it was added: a line break, or
        // past the end of the line)
        const ch = [...ins.typed].at(-1);
        ins.typed = ins.typed.slice(0, -ch.length);
        this.cursor -= ch.length;
        this.edit(this.cursor, this.cursor + ch.length, ins.replaced.pop());
      } else if (this.cursor > lineStart(this.text, this.cursor)) this.cursor--;
      return;
    }
    if (k === '<CR>') k = '\n';
    if (!isChar(k)) return;
    ins.typed += k;
    ins.replaced.push(...this.overwrite(k));
  }

  /** Types `s` over the text at the cursor; what each character replaced ('' where it was added). */
  overwrite(s) {
    const was = [];
    for (const ch of s) {
      const c = this.cursor;
      const old = ch !== '\n' && c < lineEnd(this.text, c) ? String.fromCodePoint(this.text.codePointAt(c)) : '';
      this.edit(c, c + old.length, ch);
      this.cursor = c + ch.length;
      was.push(old);
    }
    return was;
  }

  // ------------------------------------------------ repeat

  repeat(count) {
    const ch = this.lastChange;
    if (!ch) return;
    const keys = [];
    if (ch.reg) keys.push('"', ch.reg);
    const n = count ?? ch.count;
    if (n) keys.push(...String(n));
    this.replaying = true;
    try {
      if (ch.visual) {
        this.replayVisual(ch, count);
        return;
      }
      this.keys = [];
      for (const k of [...keys, ...ch.keys]) {
        this.keys.push(k);
        const r = this.mode === 'normal' ? this.normal(this.keys) : this.visual(this.keys);
        if (r !== INCOMPLETE) this.keys = [];
      }
      this.afterReplay(ch);
    } finally {
      this.replaying = false;
      this.keys = [];
    }
    if (count != null) this.lastChange = { ...ch, count };
  }

  afterReplay(ch) {
    if (this.mode === 'insert') {
      const p = this.cursor;
      const typed = ch.insert || '';
      this.edit(p, p, typed);
      this.finishInsert(this.text, p + typed.length);
    } else if (this.mode === 'replace') {
      for (const k of ch.replace || '') this.replaceKey(k);
      this.replaceKey('<Esc>');
    }
  }

  replayVisual(ch, count) {
    const t = this.text;
    const v = ch.visual;
    this.anchor = this.cursor;
    const l = lineNo(t, this.cursor);
    if (v.mode === 'vline') {
      this.mode = 'vline';
      this.cursor = lineAt(t, Math.min(lineCount(t) - 1, l + v.lines - 1));
    } else {
      this.mode = 'visual';
      if (v.lines === 1) this.cursor = Math.min(lineEnd(t, this.cursor), this.cursor + v.chars - 1);
      else {
        const s = lineAt(t, Math.min(lineCount(t) - 1, l + v.lines - 1));
        this.cursor = Math.min(lineEnd(t, s), s + v.endCol);
      }
    }
    this.keys = [];
    const keys = [];
    if (ch.reg) keys.push('"', ch.reg);
    if (count ?? ch.count) keys.push(...String(count ?? ch.count));
    for (const k of [...keys, ...ch.keys]) {
      this.keys.push(k);
      const r = this.visual(this.keys);
      if (r !== INCOMPLETE) this.keys = [];
    }
    this.afterReplay(ch);
  }

  // ------------------------------------------------ visual mode

  /** The visual selection: [start, end) of the text. */
  visualRange() {
    const t = this.text;
    const a = Math.min(this.anchor, this.cursor);
    const b = Math.max(this.anchor, this.cursor);
    if (this.mode === 'vline') {
      const e = lineEnd(t, b);
      return [lineStart(t, a), e < t.length ? e + 1 : e];
    }
    return [a, fwd(t, b, 1)];
  }

  leaveVisual() {
    this.lastVisual = { mode: this.mode, anchor: this.anchor, cursor: this.cursor };
    this.mode = 'normal';
  }

  visual(keys) {
    const pre = this.prefix(keys);
    if (pre === INCOMPLETE) return INCOMPLETE;
    const [i, reg, count] = pre;
    const k = keys[i];
    const t = this.text;
    const line = this.mode === 'vline';
    const [s, e] = this.visualRange();
    const a = Math.min(this.anchor, this.cursor);
    const b = Math.max(this.anchor, this.cursor);
    const l1 = lineNo(t, a);
    const l2 = lineNo(t, b);
    const range = line ? { linewise: true, l1, l2 } : { start: s, end: e };
    const vmode = this.mode;
    const record = (opKeys) => {
      if (this.replaying) return;
      this.lastChange = {
        keys: opKeys, count, reg, insert: null,
        visual: { mode: vmode, lines: l2 - l1 + 1, chars: e - s, endCol: b - lineStart(t, b) },
      };
    };
    const done = () => {
      if (this.mode === 'visual' || this.mode === 'vline') this.leaveVisual();
    };
    const opOn = (op, r, opKeys) => {
      if (op !== 'y') record(opKeys);
      this.leaveVisual();
      this.cursor = r.linewise ? lineAt(t, r.l1) : r.start;
      this.operate(op, r, reg, count);
      if (op === 'y') this.cursor = clampCursor(this.text, a);
    };

    switch (k) {
      case '<Esc>': case '<C-[>': case '<C-c>':
        done();
        this.cursor = clampCursor(t, this.cursor);
        return true;
      case 'v': case 'V': {
        const want = k === 'v' ? 'visual' : 'vline';
        if (this.mode === want) {
          done();
          this.cursor = clampCursor(t, this.cursor);
        } else this.mode = want;
        return true;
      }
      case 'o': case 'O':
        [this.anchor, this.cursor] = [this.cursor, this.anchor];
        return true;
      case 'd': case 'x': case '<Del>':
        opOn('d', range, [k]);
        return true;
      case 'X': case 'D':
        opOn('d', { linewise: true, l1, l2 }, [k]);
        return true;
      case 'y':
        opOn('y', range, [k]);
        return true;
      case 'Y':
        opOn('y', { linewise: true, l1, l2 }, [k]);
        return true;
      case 'c': case 's':
        opOn('c', range, [k]);
        return true;
      case 'C': case 'S': case 'R':
        opOn('c', { linewise: true, l1, l2 }, [k]);
        return true;
      case '>': case '<':
        opOn(k, { linewise: true, l1, l2, times: count || 1 }, [k]);
        return true;
      case '~': case 'u': case 'U':
        opOn(k === '~' ? 'g~' : k === 'u' ? 'gu' : 'gU', range, [k]);
        return true;
      case 'J': {
        record([k]);
        this.leaveVisual();
        this.cursor = a;
        this.join(Math.max(2, l2 - l1 + 1), true);
        return true;
      }
      case 'r': {
        if (i + 1 >= keys.length) return INCOMPLETE;
        const ch = keys[i + 1];
        if (!isChar(ch)) throw INVALID;
        record(keys.slice(i, i + 2));
        this.leaveVisual();
        const [rs, re] = [s, e];
        this.edit(rs, re, t.slice(rs, re).replace(/[^\n]/gu, ch));
        this.cursor = clampCursor(this.text, rs);
        return true;
      }
      case 'p': case 'P':
        record([k]);
        this.visualPut(reg, count || 1);
        return true;
      case ':':
        this.leaveVisual();
        this.cursor = clampCursor(t, this.cursor);
        this.prompt = { kind: ':' };
        this.out.prompt = { kind: ':', init: "'<,'>" };
        return true;
      case '/': case '?':
        this.prompt = { kind: k, count, visual: true };
        this.out.prompt = { kind: k, init: '' };
        return true;
      case 'i': case 'a': {
        if (i + 1 >= keys.length) return INCOMPLETE;
        const obj = keys[i + 1];
        const grow = this.mode === 'visual' && this.anchor !== this.cursor;
        if (grow && (obj === 'w' || obj === 'W')) {
          // a selection of more than one character grows by the next word (or blanks): the
          // one before it, when the cursor is at its start
          this.growByWord(k === 'a', count || 1, obj === 'W');
          return true;
        }
        let r = this.textObject(obj, k === 'a', count || 1);
        // the pair the selection is already: the one around it
        if (grow && r && !r.linewise && /^[()b[\]{}B<>]$/.test(obj) && r.start >= s && r.end <= e) {
          r = this.textObject(obj, k === 'a', (count || 1) + 1);
        }
        if (!r) throw INVALID;
        if (r.linewise) {
          if (this.mode === 'visual') this.mode = 'vline';
          this.anchor = lineAt(t, r.l1);
          this.cursor = lineAt(t, r.l2);
        } else if (r.end > r.start) {
          this.anchor = this.anchor === this.cursor ? r.start : Math.min(this.anchor, r.start);
          this.cursor = r.end - 1;
        }
        return true;
      }
      case 'g': {
        if (i + 1 >= keys.length) return INCOMPLETE;
        const g = keys[i + 1];
        if (g === 'J') {
          record(keys.slice(i, i + 2));
          this.leaveVisual();
          this.cursor = a;
          this.join(Math.max(2, l2 - l1 + 1), false);
          return true;
        }
        if (g === 'v') {
          if (this.lastVisual) {
            const now = { mode: this.mode, anchor: this.anchor, cursor: this.cursor };
            Object.assign(this, this.lastVisual);
            this.lastVisual = now;
          }
          return true;
        }
        if (g === '~' || g === 'u' || g === 'U') {
          opOn('g' + g, range, keys.slice(i, i + 2));
          return true;
        }
        break;
      }
      default:
        break;
    }
    const mv = this.motionKeys(keys, i);
    if (mv === INCOMPLETE) return INCOMPLETE;
    if (mv === INVALID) throw INVALID;
    const r = this.motion(mv, count, null);
    if (!r) throw INVALID;
    this.moveTo(r);
    return true;
  }

  visualPut(reg, count) {
    if ((reg === '+' || reg === '*') && !this.replayingClipboard) {
      this.pendingPut = { count, visual: { mode: this.mode, anchor: this.anchor, cursor: this.cursor }, change: this.lastChange };
      this.out.readClipboard = true;
      return;
    }
    const r = this.getReg(reg);
    if (!r) this.error(`nothing in register ${reg || '"'}`);
    const t = this.text;
    const [s, e] = this.visualRange();
    const line = this.mode === 'vline';
    this.leaveVisual();
    // what the selection held goes to the unnamed register (and "1 or "-)
    const old = t.slice(s, e);
    const body = r.text.repeat(count);
    let ins;
    if (line) ins = r.linewise ? body : body + '\n';
    else ins = r.linewise ? '\n' + body : body;
    if (line && e === t.length && !t.endsWith('\n')) ins = ins.replace(/\n$/, '');
    this.edit(s, e, ins);
    this.setReg(null, line ? (old.endsWith('\n') ? old : old + '\n') : old, line, 'delete');
    this.cursor = clampCursor(this.text, r.linewise || line ? firstNonBlank(this.text, s + (ins[0] === '\n' ? 1 : 0)) : s + ins.length - 1);
  }

  // ------------------------------------------------ the command line

  searchCommand(p, line) {
    const pat = line || this.lastSearch?.pat;
    if (!pat) this.error('no previous search');
    const back = p.kind === '?';
    this.lastSearch = { pat, back };
    if (p.op) {
      const r = this.searchMotion(pat, back, p.count || 1);
      if (!r) throw INVALID;
      this.operate(p.op, this.rangeOf(r), p.reg, p.count);
      if (p.op !== 'y') this.lastChange = { keys: [...p.op, `\u0000${p.kind}${pat}`], count: p.count, reg: p.reg, insert: null };
      return;
    }
    const r = this.searchMotion(pat, back, p.count || 1);
    if (!r) throw INVALID;
    this.moveTo(r);
  }

  /** The line a range address names (0-based), or NaN. */
  address(a) {
    const t = this.text;
    const cur = lineNo(t, this.cursor);
    const m = /^(\.|\$|\d+|'[<>]|)([+-]\d*)?$/.exec(a.trim());
    if (!m) return NaN;
    let l;
    if (m[1] === '.' || m[1] === '') l = cur;
    else if (m[1] === '$') l = lineCount(t) - 1;
    else if (m[1] === "'<" || m[1] === "'>") {
      const v = this.lastVisual;
      if (!v) return NaN;
      const x = m[1] === "'<" ? Math.min(v.anchor, v.cursor) : Math.max(v.anchor, v.cursor);
      l = lineNo(t, Math.min(x, t.length));
    } else l = Number(m[1]) - 1;
    if (m[2]) l += m[2].length > 1 ? Number(m[2]) : m[2] === '+' ? 1 : -1;
    return l;
  }

  ex(input) {
    const t = this.text;
    let line = input.trim().replace(/^:+/, '');
    if (!line) return;
    // the range
    let range = null;
    const rm = /^(%|(?:\.|\$|\d+|'[<>])?(?:[+-]\d*)?(?:\s*,\s*(?:\.|\$|\d+|'[<>])?(?:[+-]\d*)?)?)/.exec(line);
    let rtext = rm ? rm[1] : '';
    if (rtext) {
      line = line.slice(rtext.length).trim();
      if (rtext === '%') range = [0, lineCount(t) - 1];
      else {
        const parts = rtext.split(',');
        const a = this.address(parts[0]);
        const b = parts.length > 1 ? this.address(parts[1]) : a;
        if (Number.isNaN(a) || Number.isNaN(b)) this.error(`invalid range: ${rtext}`);
        range = [Math.min(a, b), Math.max(a, b)];
      }
      range = range.map((l) => Math.max(0, Math.min(lineCount(t) - 1, l)));
    }
    const cur = lineNo(t, this.cursor);
    const [r1, r2] = range || [cur, cur];
    if (!line) {
      // :{n}: to that line
      this.cursor = clampCursor(t, firstNonBlank(t, lineAt(t, r2)));
      this.want = this.col(this.cursor);
      this.out.jump = true;
      return;
    }
    const cm = /^([a-zA-Z]+|[<>&!]+)(!?)\s*(.*)$/s.exec(line);
    const name = cm ? cm[1] : line[0];
    const bang = cm ? cm[2] : '';
    const arg = cm ? cm[3] : line.slice(1);
    const is = (full, min) => name.length >= min && full.startsWith(name);
    if (name === 's' || is('substitute', 2) || (/^s[^a-zA-Z0-9\s]/.test(line))) {
      this.substitute(line.replace(/^s(?:u(?:b(?:s(?:t(?:i(?:t(?:u(?:t(?:e)?)?)?)?)?)?)?)?)?/, ''), r1, r2);
      return;
    }
    if (name === '&' || name === '&&') {
      this.substitute(name === '&&' ? '&' : arg, r1, r2);
      return;
    }
    if (is('write', 1) || is('wall', 2)) {
      this.out.cmd = { name: 'write', bang: !!bang };
      return;
    }
    if (name === 'wq' || is('xit', 1) || name === 'wqa' || name === 'xa' || name === 'wqall') {
      this.out.cmd = { name: 'writequit', bang: !!bang };
      return;
    }
    if (is('quit', 1) || name === 'qa' || name === 'qall' || name === 'clo' || name === 'close') {
      this.out.cmd = { name: 'quit', bang: !!bang };
      return;
    }
    if (is('nohlsearch', 3)) return;
    if (is('undo', 1)) {
      this.out.cmd = { name: 'undo', count: 1 };
      return;
    }
    if (is('redo', 3)) {
      this.out.cmd = { name: 'redo', count: 1 };
      return;
    }
    if (is('delete', 1) || is('yank', 1)) {
      const yank = name[0] === 'y';
      const reg = /^[a-zA-Z"+*_]/.test(arg) ? arg[0] : null;
      this.cursor = lineAt(t, r1);
      this.operate(yank ? 'y' : 'd', { linewise: true, l1: r1, l2: r2 }, reg, null);
      return;
    }
    if (/^[<>]+$/.test(name)) {
      this.shift(r1, r2, name[0] === '<', name.length);
      return;
    }
    if (is('join', 1)) {
      this.cursor = lineAt(t, r1);
      this.join(Math.max(2, r2 - r1 + 1), !bang);
      return;
    }
    if (is('set', 2)) {
      for (const opt of arg.split(/\s+/).filter(Boolean)) this.set(opt);
      return;
    }
    if (is('registers', 3) || is('display', 2)) {
      const shown = [...this.regs].map(([k, v]) => `"${k} ${JSON.stringify(v.text).slice(1, -1).slice(0, 40)}`);
      this.msg(shown.join('   ') || 'no registers');
      return;
    }
    this.error(`not an editor command: ${input.trim()}`);
  }

  set(opt) {
    const m = /^(no|inv)?([a-z]+)(!)?$/.exec(opt);
    if (!m) this.error(`unknown option: ${opt}`);
    const NAMES = { nu: 'number', number: 'number', ic: 'ignorecase', ignorecase: 'ignorecase', scs: 'smartcase', smartcase: 'smartcase' };
    const name = NAMES[m[2]];
    if (!name) this.error(`unknown option: ${opt}`);
    const toggle = m[1] === 'inv' || !!m[3];
    if (name === 'number') {
      this.out.cmd = { name: 'set', option: 'number', value: toggle ? 'toggle' : m[1] !== 'no' };
      return;
    }
    this.opts[name] = toggle ? !this.opts[name] : m[1] !== 'no';
  }

  substitute(rest, r1, r2) {
    const t = this.text;
    let pat;
    let rep;
    let flags;
    if (!rest || /^\s*[&gciIn]*\s*$/.test(rest)) {
      if (!this.lastSub) this.error('no previous substitute');
      ({ pat, rep } = this.lastSub);
      flags = rest.trim();
    } else {
      const sep = rest[0];
      const parts = [];
      let cur = '';
      for (let i = 1; i < rest.length; i++) {
        const ch = rest[i];
        if (ch === '\\' && i + 1 < rest.length) {
          cur += rest[i + 1] === sep ? sep : ch + rest[i + 1];
          i++;
        } else if (ch === sep && parts.length < 2) {
          parts.push(cur);
          cur = '';
        } else cur += ch;
      }
      parts.push(cur);
      [pat, rep = '', flags = ''] = parts;
      if (!pat) pat = this.lastSearch?.pat;
      if (!pat) this.error('no previous pattern');
      flags = flags.trim();
    }
    if (/[^&gciIn]/.test(flags)) this.error(`trailing characters: ${flags}`);
    if (flags.includes('c')) this.error('the c flag (confirm each) is not supported: use the find bar (Ctrl+H)');
    this.lastSub = { pat, rep };
    this.lastSearch = { pat, back: false };
    const opts = { ...this.opts };
    if (flags.includes('i')) Object.assign(opts, { ignorecase: true, smartcase: false });
    if (flags.includes('I')) opts.ignorecase = false;
    const re = searchRegExp(pat, opts, flags.includes('g') ? 'g' : '');
    if (!re) this.error(`bad pattern: ${pat}`);
    const s = lineAt(t, r1);
    const e = lineEnd(t, lineAt(t, r2));
    let subs = 0;
    let changedLines = 0;
    let lastLine = -1;
    const out = t.slice(s, e).split('\n').map((ln, i) => {
      let n = 0;
      re.lastIndex = 0;
      const r = ln.replace(re, (...m) => {
        n++;
        const groups = typeof m.at(-1) === 'object' ? m.slice(0, -3) : m.slice(0, -2);
        return expandReplacement(rep, groups);
      });
      if (n) {
        subs += n;
        changedLines++;
        lastLine = r1 + i;
      }
      return r;
    });
    if (!subs) this.error(`pattern not found: ${pat}`);
    if (flags.includes('n')) {
      this.msg(`${subs} match${subs > 1 ? 'es' : ''} on ${changedLines} line${changedLines > 1 ? 's' : ''}`);
      return;
    }
    const body = out.join('\n');
    this.edit(s, e, body);
    // the cursor: on the last line substituted (its first non-blank)
    const idx = lastLine - r1;
    const at = s + (idx ? out.slice(0, idx).join('\n').length + 1 : 0);
    this.cursor = clampCursor(this.text, firstNonBlank(this.text, at));
    this.want = this.col(this.cursor);
    if (subs > 1 || changedLines > 1) this.msg(`${subs} substitution${subs > 1 ? 's' : ''} on ${changedLines} line${changedLines > 1 ? 's' : ''}`);
  }
}

function swapCase(s) {
  return [...s].map((ch) => {
    const u = ch.toUpperCase();
    return u === ch ? ch.toLowerCase() : u;
  }).join('');
}

// ---------------------------------------------------------------- keys

/**
 * The name vim gives a key event (`k`: key, ctrlKey, metaKey, altKey), or null for a key
 * it leaves to the page (a shortcut, a modifier alone). Ctrl+R, Ctrl+D, Ctrl+U and Ctrl+[ are
 * vim's; the others (Ctrl+C, Ctrl+S, Ctrl+F…) and, on a Mac, ⌘ ones are the page's. On a
 * Mac (`mac`), a character typed with Option is that character: many layouts have [ ] { } |
 * @ ~ \ only there. Elsewhere Alt+key is a menu's or the browser's (AltGr is Ctrl+Alt).
 */
export function vimKey(k, mac = false) {
  const { key } = k;
  if (!key || k.metaKey) return null;
  if (k.ctrlKey && !k.altKey) {
    const l = /^[a-z]$/i.test(key) ? key.toLowerCase() : /^Key([A-Z])$/.exec(k.code || '')?.[1]?.toLowerCase();
    if (key === '[' || k.code === 'BracketLeft') return '<C-[>';
    if (['r', 'd', 'u'].includes(l)) return `<C-${l}>`;
    return null;
  }
  const NAMED = {
    Escape: '<Esc>', Enter: '<CR>', Backspace: '<BS>', Delete: '<Del>', Tab: '<Tab>',
    ArrowLeft: '<Left>', ArrowRight: '<Right>', ArrowUp: '<Up>', ArrowDown: '<Down>', Home: '<Home>', End: '<End>',
  };
  if (NAMED[key]) return NAMED[key];
  if (k.altKey && !k.ctrlKey && !mac) return null;
  return [...key].length === 1 ? key : null;
}
