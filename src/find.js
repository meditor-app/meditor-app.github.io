// Find and replace in the source: where a query matches a text, and what replacing the
// matches gives. Pure, so tested headless; the find bar (src/ui/findbar.js) only shows the result.
//
// A query is plain text or a regular expression (JavaScript's), optionally matching case
// and only whole words. Replacements in regular-expression mode may use $1, $<name>, $&
// and \n, \t as in most editors.

import { decodeEntities } from './markdown.js';

/** @typedef {{caseSensitive?: boolean, wholeWord?: boolean, regex?: boolean}} FindOptions */
/** @typedef {{start: number, end: number}} Match */

/** More than this many matches are not listed (the counter says "10000+"). */
export const MAX_MATCHES = 10000;

export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The query as a global RegExp, or an error message for an invalid regular expression.
 * Tried with the `u` flag first (so that whole words and `.` know about non-ASCII letters),
 * then without it, since some patterns people type (`\-`, `\:`) are only valid without.
 */
export function compile(query, { caseSensitive = false, wholeWord = false, regex = false } = {}) {
  if (!query) return { re: null, error: '' };
  const body = regex ? query : escapeRegExp(query);
  const flags = 'gm' + (caseSensitive ? '' : 'i');
  let error = '';
  for (const [u, word] of [['u', '[\\p{L}\\p{N}_]'], ['', '\\w']]) {
    const src = wholeWord ? `(?<!${word})(?:${body})(?!${word})` : body;
    try {
      return { re: new RegExp(src, flags + u), error: '' };
    } catch (e) {
      error ||= String(e.message).replace(/^Invalid regular expression: \/.*\/[a-z]*: /s, '');
    }
  }
  return { re: null, error };
}

/**
 * Past an empty match: one character on, or a whole surrogate pair. Without the `u` flag
 * (see compile) a regular expression would find the place between the two halves too;
 * neither Enter nor replace goes there, since replacing there would split the character.
 */
function advance(text, i) {
  if (i < text.length - 1) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) return i + 2;
    }
  }
  return i + 1;
}

/** Every match of `re` in `text`, in order; empty matches are listed too but never loop. */
function* scan(text, re) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    yield m;
    if (m[0] === '') re.lastIndex = advance(text, re.lastIndex);
    if (re.lastIndex > text.length) break;
  }
}

/**
 * All matches of `query` in `text`.
 * @returns {{matches: Match[], error: string, capped: boolean}}
 */
export function findAll(text, query, opts = {}) {
  const { re, error } = compile(query, opts);
  const matches = [];
  if (!re) return { matches, error, capped: false };
  for (const m of scan(text, re)) {
    if (matches.length >= MAX_MATCHES) return { matches, error: '', capped: true };
    matches.push({ start: m.index, end: m.index + m[0].length });
  }
  return { matches, error: '', capped: false };
}

/** Index of the first match starting at or after `pos`, wrapping around; -1 if none. */
export function matchFrom(matches, pos) {
  if (!matches.length) return -1;
  let lo = 0;
  let hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (matches[mid].start < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo === matches.length ? 0 : lo;
}

/** Index of the last match starting before `pos`, wrapping around; -1 if none. */
export function matchBefore(matches, pos) {
  if (!matches.length) return -1;
  const i = matchFrom(matches, pos);
  const j = (i === 0 && matches[0].start >= pos ? matches.length : i) - 1;
  return j < 0 ? matches.length - 1 : j;
}

/**
 * The replacement for one regular-expression match: $1…$99, $<name>, $&, $`, $', $$
 * as in String.prototype.replace, and \n, \t, \\ for a line break, a tab, a backslash.
 */
export function expand(template, m) {
  return template.replace(/\$(?:(\$)|(&)|(`)|(')|(\d\d?)|<([^>]*)>)|\\([nt\\])/g,
    (all, dollar, amp, pre, post, num, name, esc) => {
      if (dollar) return '$';
      if (amp) return m[0];
      if (pre) return m.input.slice(0, m.index);
      if (post) return m.input.slice(m.index + m[0].length);
      if (esc) return esc === 'n' ? '\n' : esc === 't' ? '\t' : '\\';
      if (name !== undefined) return m.groups ? (m.groups[name] ?? '') : all;
      // two digits if there is such a group, else one digit and a literal one
      let n = +num;
      let rest = '';
      if (num.length === 2 && n >= m.length) {
        n = +num[0];
        rest = num[1];
      }
      return n >= 1 && n < m.length ? (m[n] ?? '') + rest : all;
    });
}

/** What replaces the match at `match`: the template expanded (regex mode) or as is. */
function replacementAt(text, match, query, template, opts) {
  if (!opts.regex) return template;
  const { re } = compile(query, opts);
  if (!re) return null;
  const sticky = new RegExp(re.source, re.flags.replace('g', '') + 'y');
  sticky.lastIndex = match.start;
  const m = sticky.exec(text);
  if (!m || m.index + m[0].length !== match.end) return null;
  return expand(template, m);
}

/**
 * Replace one match. Returns the new text and where the replacement is, or null when
 * `match` is no longer a match (the text changed under it).
 */
export function replaceOne(text, match, query, template, opts = {}) {
  const rep = replacementAt(text, match, query, template, opts);
  if (rep === null) return null;
  return {
    text: text.slice(0, match.start) + rep + text.slice(match.end),
    start: match.start,
    end: match.start + rep.length,
  };
}

/**
 * Replace every match (not capped at MAX_MATCHES).
 * @returns {{text: string, count: number, first: number, error: string}} `first` is where
 *   the first replacement starts (-1 if none).
 */
export function replaceAll(text, query, template, opts = {}) {
  const { re, error } = compile(query, opts);
  if (!re) return { text, count: 0, first: -1, error };
  const out = [];
  let last = 0;
  let count = 0;
  let first = -1;
  for (const m of scan(text, re)) {
    if (first < 0) first = m.index;
    out.push(text.slice(last, m.index), opts.regex ? expand(template, m) : template);
    last = m.index + m[0].length;
    count++;
  }
  out.push(text.slice(last));
  return { text: count ? out.join('') : text, count, first, error: '' };
}

/**
 * Where to look for the next match after replacing `match` (the result `r` of replaceOne):
 * past the replacement, and one character further for an empty match, which would else
 * be found again at the same place (`^` or `x*` replaced with nothing changes nothing).
 */
export function anchorAfter(r, match) {
  return match.end > match.start ? r.end : advance(r.text, r.end);
}

// ---------------------------------------------------------------- a word of the page in the source
//
// A double-click in the rendered page puts the caret on the same word in the source: the
// block clicked says which lines (its data-line, and the next block's), and the word, which
// of its occurrences there. The source has markup the page does not show — `**word**`,
// `[word](word.md)`, `&eacute;` — so the word is looked for in what the lines show, roughly
// (see shown), and its place mapped back to the source.

const ENTITY_AT = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/y;
const TAG_AT = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>/y;
const AUTOLINK_AT = /<(?:[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>]+)>/y;
const IMAGE_AT = /!\[[^\]\n]*\]\([^)\n]*\)/y;
const DEST_AT = /\]\([^)\n]*\)|\]\[[^\]\n]*\]/y; // a link's destination, or its reference label
const COMMENT_AT = /<!--[\s\S]*?(?:-->|$)/y;
const DEFINITION_AT = / {0,3}\[(?!\^)[^\]\n]+\]:[^\n]*/y; // a reference definition: a line of its own, not shown
const ESCAPED = /[!-/:-@[-`{-~]/;

const sticky = (re, s, i) => {
  re.lastIndex = i;
  const m = re.exec(s);
  return m ? m[0] : null;
};

/**
 * Roughly the text `src` shows when rendered: entities decoded, backslash escapes undone,
 * HTML tags and comments, images, links' destinations and reference definitions left out (the markup characters stay: words are
 * matched whole, so `**word**` still holds `word`). `from[i]` and `to[i]` are where the
 * source of shown character i starts and ends.
 */
export function shown(src) {
  let text = '';
  const from = [];
  const to = [];
  const put = (s, a, b) => {
    for (const c of s) {
      text += c;
      for (let k = 0; k < c.length; k++) {
        from.push(a);
        to.push(b);
      }
    }
  };
  for (let i = 0; i < src.length;) {
    const c = src[i];
    let m;
    if (c === '\\' && ESCAPED.test(src[i + 1] ?? '')) {
      put(src[i + 1], i + 1, i + 2);
      i += 2;
    } else if (c === '&' && (m = sticky(ENTITY_AT, src, i))) {
      put(decodeEntities(m), i, i + m.length);
      i += m.length;
    } else if ((i === 0 || src[i - 1] === '\n') && (m = sticky(DEFINITION_AT, src, i))) {
      i += m.length;
    } else if (c === '<' && (m = sticky(COMMENT_AT, src, i))) {
      i += m.length;
    } else if (c === '<' && (m = sticky(AUTOLINK_AT, src, i))) {
      // shown as its URL
      for (let k = 1; k < m.length - 1; k++) put(m[k], i + k, i + k + 1);
      i += m.length;
    } else if (c === '<' && (m = sticky(TAG_AT, src, i))) {
      i += m.length;
    } else if (c === '!' && (m = sticky(IMAGE_AT, src, i))) {
      i += m.length;
    } else if (c === ']' && (m = sticky(DEST_AT, src, i))) {
      i += m.length;
    } else {
      put(c, i, i + 1);
      i++;
    }
  }
  return { text, from, to };
}

/** Where `word` occurs in `text`, as a whole word if it starts (ends) with a letter or digit. */
export function wordStarts(text, word, caseSensitive = true) {
  if (!word) return [];
  const edge = /^[\p{L}\p{N}]/u;
  const before = edge.test(word) ? '(?<![\\p{L}\\p{N}\\p{M}])' : '';
  const after = edge.test([...word].pop()) ? '(?![\\p{L}\\p{N}\\p{M}])' : '';
  const re = new RegExp(before + escapeRegExp(word) + after, caseSensitive ? 'gu' : 'giu');
  return [...text.matchAll(re)].map((m) => m.index);
}

/**
 * Which occurrence of `word` in `text` (0 for the first) is the one at `offset` (where a
 * double-click selected it): the number of occurrences that end at or before it.
 */
export function wordOrdinal(text, word, offset) {
  return wordStarts(text, word).filter((p) => p + word.length <= offset).length;
}

/**
 * The place of `word` in lines `a` up to (not including) `b` of `text` (0-based; `b` past the
 * last line means to the end), as offsets in `text`: its `ordinal`th occurrence among those
 * the lines show, else the first. Looked for in what the lines show (see shown), then in the
 * lines as written (in code, `&amp;` is shown as is), then ignoring case. Null when it is
 * not there, or `word` is empty.
 * @returns {{start: number, end: number} | null}
 */
export function findWordInLines(text, a, b, word, ordinal = 0) {
  if (!word) return null;
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0 && starts.length <= b; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  if (a >= starts.length) return null;
  const lo = starts[a];
  const hi = b < starts.length ? starts[b] : text.length;
  const part = text.slice(lo, hi);
  const vis = shown(part);
  const pick = (hits) => hits[ordinal] ?? hits[0];
  for (const cs of [true, false]) {
    const v = pick(wordStarts(vis.text, word, cs));
    if (v !== undefined) return { start: lo + vis.from[v], end: lo + vis.to[v + word.length - 1] };
    const r = pick(wordStarts(part, word, cs));
    if (r !== undefined) return { start: lo + r, end: lo + r + word.length };
  }
  return null;
}

/**
 * The place of `word` in the whole of `text`: its `ordinal`th occurrence among those the
 * document shows, else the first (see findWordInLines). For a page without source lines to
 * go by (GitHub's rendering), where the word's place among its occurrences on the page is
 * all there is.
 * @returns {{start: number, end: number} | null}
 */
export const findWordInText = (text, word, ordinal = 0) => findWordInLines(text, 0, Infinity, word, ordinal);

// ---------------------------------------------------------------- keyboard shortcuts
//
// Decided here, from a plain copy of the key event, so that layouts can be tested:
//   find: Ctrl+F (⌘F on macOS); replace: Ctrl+H or Ctrl+Alt+F (⌥⌘F; Ctrl+H deletes backward
//   on macOS, and ⌘H hides the browser); options: Alt+C, Alt+W, Alt+R (⌃⌥C, ⌃⌥W, ⌃⌥R on
//   macOS, where browsers take ⌥⌘C, ⌥⌘W, ⌥⌘R for themselves: Safari's ⌥⌘W closes the other
//   tabs; they are still taken when the page gets them); the quick switcher: Ctrl+P (⌘P).
// AltGr types characters, and Windows reports it as Ctrl+Alt: Czech AltGr+F is '['. Option
// on macOS types characters too (Polish Option+C is 'ć'). So off macOS a shortcut is the
// letter the key types, or on a layout without Latin letters (Russian 'а' on KeyF) the
// letter at its place; a symbol or Latin letter AltGr made never counts. On macOS, a
// shortcut with Option also needs ⌘ or ⌃, so it types nothing, and Option's character
// tells the letter (⌥F is 'ƒ'), else the key's place.

/**
 * @typedef {{key: string, code?: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean,
 *   shiftKey?: boolean, altGraph?: boolean}} KeyInfo  altGraph: getModifierState('AltGraph')
 */

/**
 * The modifier that makes shortcuts is held: ⌘ on macOS, Ctrl elsewhere (the other one not
 * held). On macOS Ctrl+letter is the text field's own (⌃E end of line, ⌃K delete to it, ⌃O
 * open a line, ⌃H delete backward), so it is no shortcut of the page's.
 */
export const commandHeld = (e, mac) => (mac ? !!e.metaKey && !e.ctrlKey : !!e.ctrlKey && !e.metaKey);

/** What Option makes of the letters on a US (or Dvorak, which follows the letters) Mac. */
const OPTION_CHARS = Object.fromEntries([...'å∫ç∂´ƒ©˙ˆ∆˚¬µ˜øπœ®ß†¨√∑≈¥Ω'].map((c, i) => [c, String.fromCharCode(97 + i)]));

/** The letter at the key's place on a US keyboard ('' for a key that is no letter). */
const placeLetter = (e) => (/^Key[A-Z]$/.test(e.code ?? '') ? e.code.slice(3).toLowerCase() : '');

/** The Latin letter a key stands for in a shortcut, lower case, or ''. */
export function keyLetter(e, mac) {
  const k = typeof e.key === 'string' ? e.key : '';
  if (/^[a-z]$/i.test(k)) return k.toLowerCase();
  if (mac && e.altKey) {
    if (OPTION_CHARS[k]) return OPTION_CHARS[k];
    return [...k].length === 1 ? placeLetter(e) : ''; // 'Dead', 'Unidentified': nothing to go by
  }
  // a letter of another script: the layout has no Latin ones (AltGr makes symbols or Latin)
  return /^\p{L}$/u.test(k) && !/\p{Script=Latin}/u.test(k) ? placeLetter(e) : '';
}

/** 'find', 'replace' or null for a key in the editor. */
export function findShortcut(e, mac) {
  if (e.altGraph || e.shiftKey || !commandHeld(e, mac)) return null;
  const l = keyLetter(e, mac);
  if (!e.altKey) return l === 'f' ? 'find' : !mac && l === 'h' ? 'replace' : null;
  return l === 'f' ? 'replace' : null;
}

/**
 * Whether a key opens the quick switcher: Ctrl+P (⌘P on macOS), which would else print.
 * Not with Shift or Alt (nor AltGr, which Windows reports as Ctrl+Alt).
 */
export function quickOpenShortcut(e, mac) {
  if (e.altGraph || e.shiftKey || e.altKey || !commandHeld(e, mac)) return false;
  return keyLetter(e, mac) === 'p';
}

const OPTION_KEYS = { c: 'caseSensitive', w: 'wholeWord', r: 'regex' };

/** The find option ('caseSensitive', 'wholeWord', 'regex') a key in the find bar toggles, or null. */
export function findOptionKey(e, mac) {
  if (e.altGraph || !e.altKey) return null;
  // macOS: ⌃⌥ (or ⌥⌘, when the browser leaves it to the page); elsewhere Alt alone
  if (mac ? !(e.ctrlKey || e.metaKey) || (e.ctrlKey && e.metaKey) : e.ctrlKey || e.metaKey) return null;
  return OPTION_KEYS[keyLetter(e, mac)] ?? null;
}

/** A tooltip's shortcuts as written for macOS, when on it. */
export function shortcutText(text, mac) {
  if (!mac) return text;
  return text.replace(/Ctrl\+H|Ctrl\+Alt\+F/g, '⌥⌘F').replace(/Ctrl\+/g, '⌘').replace(/Alt\+([CWR])\b/g, '⌃⌥$1')
    .replace(/(⌥⌘F)(, ⌥⌘F)+/g, '$1');
}
