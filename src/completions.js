// What to suggest at the caret besides a link's destination (linkassist.js): `:emoji:`
// shortcodes, footnote labels after `[^`, reference labels after `[text][`, and in a jimbeamer
// deck its `@directives` and its macros after `\`. Pure; src/ui/suggest.js shows the list.
//
// Each kind has a trigger read off the text just before the caret, narrow enough that the
// list does not open while prose is typed: an emoji wants `:` and two characters of a name
// after something that is not a letter, digit, '/', '\', ']' or ':' (so not `Note: this`, `10:30`,
// `http://`, `std::map`); a directive, `@` at the start of a line; a macro, `\` and a letter.
// None opens in code: a fenced block (or front matter), or a code span on the caret's line.
// What is typed is matched as the path list matches it: names that start with it first, then
// those with a word that does, then those that contain it, then (from three characters on)
// those it is a subsequence of (quickopen.js fuzzyMatch).
//
// Items: {label, value, detail?, icon?}; `value` replaces start..end of the text.

import { EMOJI } from './emoji.js';
import { fuzzyMatch } from './quickopen.js';
import { DEFINER, definitionEnd, expandMacros } from './texmacros.js';

const MAX = 60;

// ---------------------------------------------------------------- matching

/**
 * The `entries` ({name, …}) whose name matches `query` (ignoring case), best first: a prefix,
 * then a word's start (after '_', '-' or a space), then anywhere, then as a subsequence (a
 * query of three characters or more); shorter names first within each, or, `ordered`, in the
 * order given (a document's footnotes, as they are defined).
 */
export function rankNames(query, entries, { max = MAX, ordered = false } = {}) {
  const q = query.toLowerCase();
  const word = new RegExp(`[-_ ]${q.replace(/[^\w]/g, '\\$&')}`);
  const out = [];
  for (const e of entries) {
    const n = e.name.toLowerCase();
    let rank;
    if (n.startsWith(q)) rank = 0;
    else if (word.test(n)) rank = 1;
    else if (n.includes(q)) rank = 2;
    else if (q.length >= 3 && fuzzyMatch(q, n)) rank = 3;
    else continue;
    out.push({ e, rank });
  }
  out.sort(ordered ? (a, b) => a.rank - b.rank
    : (a, b) => a.rank - b.rank || a.e.name.length - b.e.name.length || a.e.name.localeCompare(b.e.name, 'en'));
  return out.slice(0, max).map((x) => x.e);
}

// ---------------------------------------------------------------- code

const FENCE = /^(?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/;

/**
 * Whether the line starting at `ls` is in a fenced code block (the fence lines too), or in
 * front matter (`---` on the first line, to `---` or `...`). Only fences are read, from the
 * top: an indented code block is not told apart from a list item's text.
 */
export function inCodeBlock(text, ls) {
  let pos = 0;
  let fence = null; // the open fence: [char, length]
  if (/^---[ \t]*\r?\n/.test(text)) {
    const close = /\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/g;
    close.lastIndex = 3;
    const m = close.exec(text);
    pos = m ? m.index + m[0].length : text.length;
    if (ls < pos || !m) return true;
  }
  while (pos < ls) {
    const nl = text.indexOf('\n', pos);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(pos, end);
    const m = line.match(FENCE);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence[1] && !m[2].trim()) fence = null;
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = [m[1][0], m[1].length];
    }
    if (nl < 0) break;
    pos = nl + 1;
  }
  if (fence) return true;
  // the caret's own line opening a fence
  const nl = text.indexOf('\n', ls);
  const m = text.slice(ls, nl < 0 ? text.length : nl).match(FENCE);
  return !!m && !(m[1][0] === '`' && m[2].includes('`'));
}

/** Whether the end of `before` (a line's text up to the caret) is in a code span. */
export function inCodeSpan(before) {
  let open = 0; // the length of the backtick run that opened a span, 0 outside one
  for (let i = 0; i < before.length;) {
    if (before[i] === '\\' && !open) { i += 2; continue; }
    if (before[i] !== '`') { i++; continue; }
    let j = i;
    while (before[j] === '`') j++;
    const n = j - i;
    if (!open) open = n;
    else if (n === open) open = 0;
    i = j;
  }
  return open > 0;
}

/** The text's lines outside fenced code: [line, start offset]. */
function* proseLines(text) {
  let fence = null;
  let pos = 0;
  while (pos <= text.length) {
    const nl = text.indexOf('\n', pos);
    const end = nl < 0 ? text.length : nl;
    const line = text.slice(pos, end).replace(/\r$/, '');
    const m = line.match(FENCE);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence[1] && !m[2].trim()) fence = null;
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = [m[1][0], m[1].length];
    } else yield [line, pos];
    if (nl < 0) break;
    pos = nl + 1;
  }
}

/** A line with its code spans blanked out (same length). */
const noSpans = (line) => line.replace(/(`+)(?:(?!\1)[\s\S])*?\1(?!`)/g, (s) => ' '.repeat(s.length));

// ---------------------------------------------------------------- emoji

const EMOJI_LIST = Object.entries(EMOJI).map(([name, char]) => ({ name, char }));

/**
 * The emoji shortcode being typed at `caret`: `:` and two or more of a name's characters
 * ([a-z0-9_+-]), the colon not after a letter, digit, '_', '/', '\' or another ':' (but after a
 * whole `:shortcode:`), not in a URL's word. `min`: how many characters it takes (0 when asked
 * for, Ctrl+Space). start..end: from the colon over the rest of the name and a closing colon.
 * @returns {{start: number, end: number, name: string}|null}
 */
export function emojiContext(text, caret, before, min = 2) {
  const m = before.match(/:([a-z0-9_+-]*)$/i);
  if (!m || m[1].length < min) return null;
  const colon = before.length - m[0].length;
  const prev = before.slice(0, colon);
  if (/[\p{L}\p{N}_\\/\]]$/u.test(prev)) return null;
  if (prev.endsWith(':') && !/(^|[^\p{L}\p{N}_\\/:]):[a-z0-9_+-]+:$/iu.test(prev)) return null;
  // a URL's word: https://host/:x, www.host:ab
  const word = prev.slice(prev.search(/\S*$/));
  if (/[A-Za-z][\w+.-]*:\/\/|^<?www\./i.test(word)) return null;
  const rest = text.slice(caret).match(/^[a-z0-9_+-]*:?/i)[0];
  return { start: caret - m[0].length, end: caret + rest.length, name: m[1] };
}

/** The emoji whose shortcodes match `name`: {label (the name), value `:name:`, icon (the emoji)}. */
export function emojiCandidates(name, max = MAX) {
  return rankNames(name, EMOJI_LIST, { max }).map((e) => ({ label: e.name, value: `:${e.name}:`, icon: e.char }));
}

// ---------------------------------------------------------------- footnotes, references

const FOOT_DEF = /^(?:[ \t]*>)*[ \t]{0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;
const REF_DEF = /^(?:[ \t]*>)*[ \t]{0,3}\[(?!\^)((?:[^\]\\]|\\.){1,999})\]:[ \t]*<?([^\s>]*)/;

/** A label as CommonMark compares them: case folded, white space collapsed. */
export const normalizeLabel = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase().toLowerCase();

/**
 * The document's footnotes, outside fenced code: `defined` (label → the start of its text) and
 * `used`, the labels of its references `[^label]`, in order, as written the first time.
 */
export function footnotes(text) {
  const defined = new Map();
  const used = new Map();
  for (const [line] of proseLines(text)) {
    const d = line.match(FOOT_DEF);
    if (d && !defined.has(normalizeLabel(d[1]))) defined.set(normalizeLabel(d[1]), { label: d[1], text: d[2].trim() });
    const body = noSpans(d ? line.slice(line.indexOf(']:') + 2) : line);
    for (const m of body.matchAll(/(^|[^\\])\[\^([^\]\s]+)\]/g)) {
      const k = normalizeLabel(m[2]);
      if (!used.has(k)) used.set(k, m[2]);
    }
  }
  return { defined, used };
}

/** The document's link reference definitions, outside fenced code: [{label, url}], the first of each label. */
export function referenceDefinitions(text) {
  const out = new Map();
  for (const [line] of proseLines(text)) {
    const d = line.match(REF_DEF);
    if (d && d[2] && !out.has(normalizeLabel(d[1]))) out.set(normalizeLabel(d[1]), { label: d[1], url: d[2] });
  }
  return [...out.values()];
}

const clip = (s, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * After `[^` (and what of a label is typed): the footnotes defined in the document, or, where
 * a definition is begun (the line's start), those referenced but not yet defined. Nothing once
 * the label is closed (`[^x]:`).
 */
function footnoteSuggest(text, caret, before) {
  const m = before.match(/(^|[^\\])\[\^([^\]\s]*)$/);
  if (!m) return null;
  const typed = m[2];
  const start = caret - typed.length;
  const atLineStart = /^(?:[ \t]*>)*[ \t]{0,3}$/.test(before.slice(0, before.length - typed.length - 2));
  const rest = text.slice(caret).match(atLineStart ? /^[^\]\s[]*(?:\]:?[ \t]*)?/ : /^[^\]\s[]*\]?/)[0];
  const end = caret + rest.length;
  const { defined, used } = footnotes(text);
  let entries;
  if (atLineStart) {
    entries = [...used].filter(([k]) => !defined.has(k)).map(([, label]) => ({ name: label, detail: 'referenced, not defined' }));
  } else {
    entries = [...defined.values()].map((d) => ({ name: d.label, detail: clip(d.text) }));
  }
  const close = atLineStart ? ']: ' : ']';
  const items = rankNames(typed, entries, { ordered: true }).map((e) => ({ label: `^${e.name}`, value: e.name + close, detail: e.detail }));
  return items.length ? { start, end, items } : null;
}

/**
 * After `[text][` (a full reference link; `![alt][` too): the labels of the document's
 * reference definitions, compared as CommonMark compares labels. With nothing typed yet, the
 * one named like the text comes first.
 */
function referenceSuggest(text, caret, before) {
  const m = before.match(/\]\[((?:[^\]\\[]|\\.)*)$/);
  if (!m) return null;
  const close = before.length - m[0].length; // the ']'
  if (close > 0 && before[close - 1] === '\\') return null;
  // the '[' that opens the link text
  let depth = 0;
  let open = -1;
  for (let i = close - 1; i >= 0; i--) {
    if (before[i - 1] === '\\') continue;
    if (before[i] === ']') depth++;
    else if (before[i] === '[') {
      if (!depth) { open = i; break; }
      depth--;
    }
  }
  if (open < 0 || before[open + 1] === '^') return null;
  const typed = m[1];
  const linkText = normalizeLabel(before.slice(open + 1, close));
  const defs = referenceDefinitions(text);
  if (!defs.length) return null;
  const q = normalizeLabel(typed);
  let ranked = rankNames(q, defs.map((d) => ({ name: normalizeLabel(d.label), d })), { max: Infinity, ordered: true });
  if (!q) ranked = [...ranked.filter((r) => r.name === linkText), ...ranked.filter((r) => r.name !== linkText)];
  const items = ranked.slice(0, MAX).map(({ d }) => ({ label: d.label, value: `${d.label}]`, detail: clip(d.url) }));
  const rest = (text.slice(caret).match(/^(?:[^\]\\[\n]|\\.)*\]/) || [""])[0];
  return items.length ? { start: caret - typed.length, end: caret + rest.length, items } : null;
}

// ---------------------------------------------------------------- a jimbeamer deck

/** The `@directives` jimbeamer reads (jimbeamer.js), with what each makes. */
export const DECK_DIRECTIVES = [
  ['columns', 'columns side by side'], ['column', 'a column: @column 0.5'], ['block', 'a titled block'],
  ['alertblock', 'an alert block'], ['exampleblock', 'an example block'], ['theorem', 'a theorem'],
  ['lemma', 'a lemma'], ['corollary', 'a corollary'], ['definition', 'a definition'], ['example', 'an example'],
  ['proof', 'a proof'], ['remark', 'a remark'], ['proposition', 'a proposition'], ['claim', 'a claim'],
  ['fact', 'a fact'], ['observation', 'an observation'], ['conjecture', 'a conjecture'],
  ['center', 'centred'], ['flushleft', 'flush left'], ['flushright', 'flush right'], ['quote', 'a quote'],
  ['quotation', 'a quotation'], ['verse', 'verse'], ['note', "a speaker's note"], ['alert', 'alerted text'],
  ['only', 'on some slides: @only<2>'], ['uncover', 'uncovered: @uncover<2->'], ['visible', 'visible: @visible<2>'],
  ['invisible', 'invisible: @invisible<1>'], ['onlyenv', 'overlay'], ['uncoverenv', 'overlay'], ['visibleenv', 'overlay'],
  ['invisibleenv', 'overlay'], ['actionenv', 'overlay'], ['overprint', 'overlay'], ['minipage', 'a minipage'],
  ['if', 'if a metadata key is set'], ['ifnot', 'if it is not'], ['else', 'the other branch'],
  ['abstract', "a document's abstract"], ['preamble', 'LaTeX for the preamble'], ['end', 'ends the directive'],
].map(([name, detail]) => ({ name, detail }));

/** Macros jimbeamer sets (jimbeamer.js), offered after `\` in a deck beside its own. */
export const DECK_MACROS = `pause pausex xpause alert textbf emph textit texttt textsc underline sout structure
  hlbl hlgr hlrd hlorg hlgrey hldgr hlvio textcolor color colorbox url href hyperlink includegraphics footnote cite
  only uncover visible invisible onslide alt temporal vspace hspace vfill hfill medskip bigskip smallskip newline
  tiny scriptsize footnotesize small normalsize large Large LARGE huge Huge bfseries itshape ttfamily centering
  textsuperscript textsubscript ldots item begin end label newcommand renewcommand def DeclareMathOperator
  checkmark today rule phantom`.split(/\s+/);

/** The deck's own macros: name → {nargs}, from every definition in it (texmacros.js). */
export function deckMacros(text) {
  const macros = new Map();
  const re = new RegExp(DEFINER.source, 'g');
  let m;
  while ((m = re.exec(text))) {
    const end = definitionEnd(text, m.index);
    if (end <= m.index) continue;
    try {
      expandMacros(text.slice(m.index, end), macros, { collect: true });
    } catch { /* a definition it cannot read is not offered */ }
    re.lastIndex = end;
  }
  return macros;
}

/** `@` (and a name) at the start of a line of a deck: its directives. */
function directiveSuggest(text, caret, before) {
  const m = before.match(/^([ \t]*)@([A-Za-z][-\w]*|)$/);
  if (!m) return null;
  const typed = m[2];
  if (DECK_DIRECTIVES.some((d) => d.name === typed)) return null; // typed whole: Enter is a new line
  const rest = text.slice(caret).match(/^[-\w]*/)[0];
  const items = rankNames(typed, DECK_DIRECTIVES).map((d) => ({ label: `@${d.name}`, value: `@${d.name}`, detail: d.detail }));
  return items.length ? { start: caret - typed.length - 1, end: caret + rest.length, items } : null;
}

/** `\` and a letter in a deck: its own macros, then jimbeamer's. */
function macroSuggest(text, caret, before, min) {
  const m = before.match(/(^|[^\\])(?:\\\\)*\\([A-Za-z@]*)$/);
  if (!m || m[2].length < min) return null;
  const typed = m[2];
  const own = deckMacros(text);
  const known = new Set([...own.keys(), ...DECK_MACROS]);
  if (known.has(typed)) return null;
  const entries = [
    ...[...own].map(([name, d]) => ({ name, detail: d.nargs ? `the deck's, ${d.nargs} argument${d.nargs > 1 ? 's' : ''}` : "the deck's", own: true })),
    ...DECK_MACROS.filter((n) => !own.has(n)).map((name) => ({ name })),
  ];
  // the deck's own first, as they rank
  const ranked = rankNames(typed, entries, { max: Infinity });
  const items = [...ranked.filter((e) => e.own), ...ranked.filter((e) => !e.own)].slice(0, MAX)
    .map((e) => ({ label: `\\${e.name}`, value: `\\${e.name}`, ...(e.detail ? { detail: e.detail } : {}) }));
  const rest = text.slice(caret).match(/^[A-Za-z@]*/)[0];
  return items.length ? { start: caret - typed.length - 1, end: caret + rest.length, items } : null;
}

// ---------------------------------------------------------------- all of it

/**
 * What to suggest at `caret` in the Markdown `text` (the caret's line read up to it), other
 * than a link's destination: {start, end, items, kind} or null. `deck`: it is a jimbeamer
 * deck; `explicit`: asked for (Ctrl+Space), so a shorter trigger does (`:` or `\` alone).
 */
export function suggestMore(text, caret, { deck = false, explicit = false } = {}) {
  const ls = text.lastIndexOf('\n', caret - 1) + 1;
  const before = text.slice(ls, caret);
  // a cheap look first: nothing here can start a suggestion
  if (!/[:[@\\][^\s:[@\\]*$/.test(before) && !/\]\[[^\]]*$/.test(before)) return null;
  let kind = null;
  let s = null;
  const code = () => inCodeSpan(before) || inCodeBlock(text, ls);
  if (deck && (s = directiveSuggest(text, caret, before))) kind = 'directive';
  else if (deck && (s = macroSuggest(text, caret, before, explicit ? 0 : 1))) kind = 'macro';
  else if ((s = footnoteSuggest(text, caret, before))) kind = 'footnote';
  else if ((s = referenceSuggest(text, caret, before))) kind = 'reference';
  else {
    const e = emojiContext(text, caret, before, explicit ? 0 : 2);
    if (e) {
      const items = emojiCandidates(e.name);
      if (items.length) { s = { start: e.start, end: e.end, items }; kind = 'emoji'; }
    }
  }
  if (!s || code()) return null;
  return { ...s, kind };
}
