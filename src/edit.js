// Editing commands on plain text and a selection — what the toolbar buttons and the
// keyboard shortcuts do. Pure: each takes {text, start, end} and returns a new one, so
// they are tested headless and the page only has to apply the result to the textarea.

/** @typedef {{text: string, start: number, end: number}} Sel */

const lineStart = (text, i) => text.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (text, i) => {
  const j = text.indexOf('\n', i);
  return j < 0 ? text.length : j;
};

/** Bold, italic, code, strike…: wrap the selection, or unwrap it if already wrapped. */
export function wrap({ text, start, end }, before, after = before, placeholder = '') {
  const sel = text.slice(start, end);
  // "*" and "**" share a character: "**word**" is not italic, "***word***" is both
  const emph = before === after && /^([*_])\1?$/.test(before);
  const run = (s) => s.match(new RegExp(`^\\${before[0]}*`))[0].length;
  const has = (left, right) => {
    const r = Math.min(run(left), run(right));
    return before.length === 1 ? r % 2 === 1 : r >= 2;
  };
  const around = emph
    ? has([...text.slice(0, start)].reverse().join(''), text.slice(end))
    : text.slice(start - before.length, start) === before && text.slice(end, end + after.length) === after;
  const inside = emph
    ? sel.length >= 2 * before.length && has(sel, [...sel].reverse().join(''))
    : sel.startsWith(before) && sel.endsWith(after) && sel.length >= before.length + after.length;
  if (around) {
    return {
      text: text.slice(0, start - before.length) + sel + text.slice(end + after.length),
      start: start - before.length,
      end: end - before.length,
    };
  }
  if (inside) {
    const inner = sel.slice(before.length, sel.length - after.length);
    return { text: text.slice(0, start) + inner + text.slice(end), start, end: start + inner.length };
  }
  // keep surrounding whitespace outside the markers: "**word **" is not bold
  const lead = sel.match(/^\s*/)[0];
  const trail = sel.slice(lead.length).match(/\s*$/)[0];
  const core = sel.slice(lead.length, sel.length - trail.length) || placeholder;
  const s = start + lead.length + before.length;
  return {
    text: text.slice(0, start) + lead + before + core + after + trail + text.slice(end),
    start: s,
    end: s + core.length,
  };
}

/** The lines the selection touches, as [from, to) offsets. */
function lineRange({ text, start, end }) {
  const from = lineStart(text, start);
  const to = lineEnd(text, end > start && text[end - 1] === '\n' ? end - 1 : end);
  return [from, to];
}

/** Rewrite each selected line with `fn(line, index)`; keeps the lines selected. */
export function mapLines(sel, fn) {
  const [from, to] = lineRange(sel);
  const lines = sel.text.slice(from, to).split('\n');
  const out = lines.map(fn).join('\n');
  const text = sel.text.slice(0, from) + out + sel.text.slice(to);
  if (sel.start === sel.end) {
    // a bare cursor follows the end of its line's change
    const delta = out.length - (to - from);
    const pos = Math.max(from, sel.start + delta);
    return { text, start: pos, end: pos };
  }
  return { text, start: from, end: from + out.length };
}

const LIST = /^(\s*)(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const QUOTE = /^(?:[ \t]*>[ \t]?)*/;
const BREAK = /^\s*([-*_])(?:\s*\1){2,}\s*$/;

/** The selected lines, and whether every non-blank one passes `test` (false if all are blank). */
function selectedLines(sel, test) {
  const [from, to] = lineRange(sel);
  const lines = sel.text.slice(from, to).split('\n');
  const nonBlank = lines.filter((l) => l.trim());
  return { lines, all: nonBlank.length > 0 && nonBlank.every(test) };
}

/** Split a line into its blockquote markers and the rest. */
const splitQuote = (l) => {
  const q = l.match(QUOTE)[0];
  return [q, l.slice(q.length)];
};

/** Apply `fn` to each selected line without its blockquote markers. */
const mapInQuote = (sel, fn) => mapLines(sel, (l) => {
  const [q, rest] = splitQuote(l);
  return q + fn(rest);
});

/**
 * Put list markers on the selected lines, keeping each line's blockquote markers and the
 * nesting: `marker(n)` gives the marker of the n-th item (1-based) at its level, and
 * children move with their parent's content column when the marker's width changes. A
 * line indented into the content of an item above it stays that item's continuation.
 */
function setListMarkers(sel, lines, marker) {
  const stack = []; // the items above: their content columns before and after
  const counts = [];
  let quote = null;
  return mapLines(sel, (l) => {
    const [q, rest] = splitQuote(l);
    if (!rest.trim() && lines.length > 1) return l;
    if (q !== quote) { stack.length = 0; counts.length = 0; quote = q; }
    const m = rest.match(LIST);
    const ind = m ? m[1].length : rest.match(/^\s*/)[0].length;
    while (stack.length && ind < stack.at(-1).oldContent) stack.pop();
    const top = stack.at(-1);
    const pad = ' '.repeat(top ? top.newContent + ind - top.oldContent : ind);
    if (!m && top) return q + pad + rest.slice(ind);
    const depth = stack.length;
    counts.length = depth + 1;
    counts[depth] = (counts[depth] ?? 0) + 1;
    // (a task keeps its box, ticked or not, when the items become tasks)
    const box = m?.[0].match(/\[[ xX]\]\s+$/)?.[0];
    const mk = box ? marker(counts[depth]).replace(/\[ \]\s+$/, box) : marker(counts[depth]);
    // a task box is part of the item's content, not of its marker
    const width = (s) => s.replace(/\[[ xX]\]\s+$/, '').length;
    // (a plain line that becomes an item has no continuation lines: the next line is an item too)
    stack.push({ oldContent: m ? width(m[0]) : Infinity, newContent: pad.length + width(mk) });
    return q + pad + mk + rest.slice(m ? m[0].length : ind);
  });
}

/** A bullet item that is neither a task nor a thematic break. */
const isBullet = (rest) => {
  const m = rest.match(/^\s*[-+*]\s+/);
  return !!m && !BREAK.test(rest) && !/^\[[ xX]\](\s|$)/.test(rest.slice(m[0].length));
};

/** Toggle a blockquote; quoting several paragraphs keeps them in one quote. */
function toggleQuote(sel) {
  const { lines, all } = selectedLines(sel, (l) => /^\s*>/.test(l));
  const first = lines.findIndex((l) => l.trim());
  const last = lines.findLastIndex((l) => l.trim());
  return mapLines(sel, (l, i) => {
    if (all) return l.replace(/^\s*>[ \t]?/, '');
    if (!l.trim() && lines.length > 1) return i > first && i < last ? '>' : l;
    return '> ' + l;
  });
}

/** Toggle a prefix ("> ", "- ") on every selected line. */
export function togglePrefix(sel, prefix) {
  if (prefix === '> ') return toggleQuote(sel);
  const { lines, all } = selectedLines(sel, (l) => isBullet(splitQuote(l)[1]));
  if (all) return mapInQuote(sel, (r) => r.replace(/^(\s*)[-+*]\s+/, '$1'));
  return setListMarkers(sel, lines, () => prefix);
}

export function orderedList(sel) {
  const { lines, all } = selectedLines(sel, (l) => /^\s*\d+[.)]\s/.test(splitQuote(l)[1]));
  if (all) return mapInQuote(sel, (r) => r.replace(/^(\s*)\d+[.)]\s+/, '$1'));
  return setListMarkers(sel, lines, (n) => `${n}. `);
}

export function taskList(sel) {
  const { lines, all } = selectedLines(sel, (l) => /^\s*[-+*]\s+\[[ xX]\]\s/.test(splitQuote(l)[1]));
  if (all) return mapInQuote(sel, (r) => r.replace(/^(\s*)[-+*]\s+\[[ xX]\]\s+/, '$1'));
  return setListMarkers(sel, lines, () => '- [ ] ');
}

/** Set an ATX heading on the selected lines, or remove it if they all have this level. */
export function heading(sel, level) {
  const H = /^\s{0,3}(#{1,6})(?:\s+|$)/;
  const { lines, all } = selectedLines(sel, (l) => l.match(H)?.[1].length === level);
  return mapLines(sel, (l) => {
    if (!l.trim() && lines.length > 1) return l;
    const m = l.match(H);
    const body = m ? l.slice(m[0].length) : l;
    return all ? body : `${'#'.repeat(level)} ${body}`;
  });
}

/** `[selection](url)`, with the url selected so it can be typed over. */
export function link(sel, isImage = false) {
  const { text, start, end } = sel;
  const label = text.slice(start, end) || (isImage ? 'alt text' : 'text');
  const url = /^(https?:\/\/|www\.)\S+$/.test(label) ? label : 'url';
  const prefix = (isImage ? '!' : '') + `[${url === label ? (isImage ? 'alt text' : label) : label}](`;
  const ins = `${prefix}${url})`;
  const s = start + prefix.length;
  return { text: text.slice(0, start) + ins + text.slice(end), start: s, end: s + url.length };
}

export function codeBlock(sel) {
  const { text, start, end } = sel;
  const inner = text.slice(start, end);
  const pre = start > 0 && text[start - 1] !== '\n' ? '\n' : '';
  const block = `${pre}\`\`\`\n${inner}${inner && !inner.endsWith('\n') ? '\n' : ''}\`\`\`\n`;
  const s = start + pre.length + 3;
  return { text: text.slice(0, start) + block + text.slice(end), start: s, end: s };
}

export function table(sel) {
  const { text, start, end } = sel;
  const pre = start > 0 && text[start - 1] !== '\n' ? '\n\n' : start > 1 && text[start - 2] !== '\n' ? '\n' : '';
  // a line straight after a table is another row: leave a blank line before any text
  const post = end < text.length && text[end] !== '\n' ? '\n' : '';
  const t = '| Column | Column |\n| ------ | ------ |\n| cell   | cell   |\n';
  const s = start + pre.length + 2;
  return { text: text.slice(0, start) + pre + t + post + text.slice(end), start: s, end: s + 6 };
}

export function rule(sel) {
  const { text, start, end } = sel;
  const pre = start > 0 && text[start - 1] !== '\n' ? '\n\n' : '\n';
  const ins = `${pre}---\n\n`;
  const p = start + ins.length;
  return { text: text.slice(0, start) + ins + text.slice(end), start: p, end: p };
}

/**
 * Tab / Shift-Tab: indent or outdent the selected lines (by two spaces, like list nesting).
 * In a code file, `unit` (see indentUnit) is what one level is, and Tab at a caret always
 * inserts it there (a line starting with "- " is no list item in, say, YAML).
 */
export function indent(sel, out = false, code = null) {
  const { text, start, end } = sel;
  const unit = code || '  ';
  if (!out && start === end && (code || !LIST.test(text.slice(lineStart(text, start), lineEnd(text, start))))) {
    return { text: text.slice(0, start) + unit + text.slice(end), start: start + unit.length, end: start + unit.length };
  }
  // out: one unit, or as much of one as there is (a tab counts as one)
  const strip = new RegExp(`^(?:\\t| {1,${unit === '\t' ? 4 : unit.length}})`);
  const r = mapLines(sel, (l) => (out ? l.replace(strip, '') : unit + l));
  if (start === end) {
    const delta = r.text.length - text.length;
    const p = Math.max(lineStart(text, start), start + delta);
    return { text: r.text, start: p, end: p };
  }
  return r;
}

/**
 * What Tab inserts in a code file: a tab if its lines are indented with tabs (or it is a
 * Makefile, whose recipes must be), else as many spaces as its smallest indentation step
 * (2 or 4; 2 when it has none yet).
 */
export function indentUnit(text, tabs = false) {
  if (tabs) return '\t';
  let tab = 0;
  let space = 0;
  const steps = new Map();
  const re = /^([ \t]+)\S/gm;
  let m;
  let n = 0;
  while ((m = re.exec(text)) && n < 2000) {
    n++;
    const ws = m[1];
    if (ws[0] === '\t') { tab++; continue; }
    space++;
    if (ws.length === 2 || ws.length === 4 || ws.length === 8) steps.set(ws.length, (steps.get(ws.length) || 0) + 1);
  }
  if (tab > space) return '\t';
  // indented by 2 in places: 2 (4 and 8 are multiples of it); else 4 if anything
  if (steps.get(2)) return '  ';
  return steps.size ? '    ' : '  ';
}

/** Enter in a code file: the new line starts indented like the one it breaks. */
export function newlineIndent(sel) {
  const { text, start } = sel;
  const from = lineStart(text, start);
  const ws = text.slice(from, start).match(/^[ \t]*/)[0];
  return insert(sel, '\n' + ws);
}

/**
 * Enter inside a list item: start the next item with the same marker (numbers count up,
 * a task starts unticked). Enter on an empty item ends the list instead. Not in a fenced
 * code block.
 * @returns {Sel|null} null when Enter should just insert a newline
 */
export function continueList(sel) {
  const { text, start, end } = sel;
  if (start !== end) return null;
  const from = lineStart(text, start);
  const line = text.slice(from, start);
  const quote = line.match(/^(\s*>\s?)+/)?.[0] ?? '';
  const rest = line.slice(quote.length);
  if (BREAK.test(text.slice(from + quote.length, lineEnd(text, start)))) return null; // "* * *"
  const m = rest.match(/^(\s*)([-+*]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/);
  if (!m && !quote) return null;
  if (inFence(text, from)) return null; // (a diff's '- ', a shell's '> ' in a code block)
  if (!m) {
    // a quote line with nothing on it but the marker: end the quote
    if (!rest.trim() && !text.slice(start, lineEnd(text, start)).trim()) {
      return { text: text.slice(0, from) + text.slice(start), start: from, end: from };
    }
    return insert(sel, '\n' + quote);
  }
  if (!rest.slice(m[0].length).trim() && start === lineEnd(text, start)) {
    // empty item: end the list
    return { text: text.slice(0, from) + quote + text.slice(start), start: from + quote.length, end: from + quote.length };
  }
  const marker = m[3] ? `${+m[3] + 1}${m[4]}` : m[2];
  const task = m[6] ? '[ ] ' : '';
  return insert(sel, `\n${quote}${m[1]}${marker}${m[5]}${task}`);
}

function insert({ text, start, end }, s) {
  return { text: text.slice(0, start) + s + text.slice(end), start: start + s.length, end: start + s.length };
}

/** Tick or untick the task-list box on source line `line` (0-based). */
export function toggleTask(text, line) {
  const lines = text.split('\n');
  const l = lines[line];
  if (l === undefined) return text;
  // list and quote markers in any mix: "> - [ ]", "- > - [ ]"
  const m = l.match(/^((?:\s*(?:>\s?|(?:[-+*]|\d+[.)])\s+))*?\s*(?:[-+*]|\d+[.)])\s+)\[([ xX])\]/);
  if (!m) return text;
  lines[line] = m[1] + (m[2] === ' ' ? '[x]' : '[ ]') + l.slice(m[0].length);
  return lines.join('\n');
}

/** Words, as a reader would count them: without code blocks, front matter and markup. */
export function countWords(text) {
  const prose = text
    .replace(/\r\n?/g, '\n')
    .replace(/^---\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/, '') // front matter
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n?[\s\S]*?(?:^[ \t]*\1[`~]*[ \t]*$|(?![\s\S]))/gm, ' ') // fences
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[A-Za-z][^<>]*>/g, ' ') // HTML tags, autolinks
    .replace(/\]\([^)\s]*(?:\s+(?:"[^"]*"|'[^']*'))?\)/g, '] ') // link and image targets
    .replace(/^[ \t]*\[[^\]\n]+\]:[ \t]*\S+.*$/gm, ' ') // link reference definitions
    .replace(/^((?:[ \t]*>)*[ \t]*(?:[-+*][ \t]+)?)\d+[.)](?=\s|$)/gm, '$1'); // list numbers
  const m = prose.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu);
  return m ? m.length : 0;
}

/** Whether line `from` (an offset) is inside a fenced code block. */
export function inFence(text, from) {
  let fence = null;
  let at = 0;
  while (at < from) {
    const end = lineEnd(text, at);
    const line = text.slice(at, end);
    const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (m && !fence && !(m[1][0] === '`' && line.slice(m[0].length).includes('`'))) fence = m[1];
    else if (m && fence && m[1][0] === fence[0] && m[1].length >= fence.length && !line.slice(m[0].length).trim()) fence = null;
    at = end + 1;
  }
  return !!fence;
}

/**
 * Whether offset `pos` is inside code: a fenced code block, or a code span on its line (a
 * backtick run before it that no run of the same length has closed yet).
 */
export function inCode(text, pos) {
  const from = lineStart(text, pos);
  if (inFence(text, from)) return true;
  let open = 0;
  for (const m of text.slice(from, pos).matchAll(/\\.|`+/g)) {
    if (m[0][0] === '\\') continue;
    if (!open) open = m[0].length;
    else if (m[0].length === open) open = 0;
  }
  return open > 0;
}

/** A link destination as written: in <…> when its parentheses do not pair up. */
function linkDest(url) {
  let depth = 0;
  for (const c of url) {
    depth += c === '(' ? 1 : c === ')' ? -1 : 0;
    if (depth < 0) break;
  }
  return depth ? `<${url}>` : url;
}

// an inline link or image on one line: [text](dest "title"); the text without brackets in it
const INLINE_LINK = /(!?)\[((?:[^[\]\\\n]|\\.)*)\]\([ \t]*(<[^<>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*)((?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*)\)/g;
const AUTOLINK = /<(https?:\/\/[^\s<>]*)>/gi;

/**
 * Pasting a URL onto an existing inline link or image (`[text](old)`, `![alt](old)`: the
 * selection inside its text or the whole of it, or the caret in its text) or an autolink
 * (`<old>`: the selection or caret in it) puts the new URL in place of the old one, the
 * title kept; the caret goes after the link. null when the selection is in no such link.
 * (Reference links, `[text][ref]`, are left alone: their URL is elsewhere.)
 */
function replaceLinkUrl({ text, start, end }, url) {
  const from = lineStart(text, start);
  const to = lineEnd(text, start);
  if (end > to) return null;
  const line = text.slice(from, to);
  const put = (ds, de, dest, close) => ({
    text: text.slice(0, from + ds) + dest + text.slice(from + de),
    start: close + dest.length - (de - ds),
    end: close + dest.length - (de - ds),
  });
  for (const m of line.matchAll(INLINE_LINK)) {
    const ms = from + m.index;
    const me = ms + m[0].length;
    const ls = ms + m[1].length + 1; // the text, between [ and ]
    const le = ls + m[2].length;
    const whole = start >= ms && start < ls && end === me; // from its ! or [ to its )
    const inText = start >= ls && end <= le;
    if (!whole && !inText) continue;
    const open = m.index + m[1].length + 1 + m[2].length + 2; // after "](", in the line
    const ds = open + line.slice(open).match(/^[ \t]*/)[0].length;
    return put(ds, ds + m[3].length, linkDest(url), me);
  }
  for (const m of line.matchAll(AUTOLINK)) {
    const ms = from + m.index;
    const me = ms + m[0].length;
    if (start >= ms && end <= me && !(start === end && (start === ms || start === me))) {
      return put(m.index + 1, m.index + m[0].length - 1, url, me);
    }
  }
  return null;
}

/**
 * Pasting one http(s) URL over selected text: `[text](url)`, the caret after it; onto an
 * existing link (see replaceLinkUrl), its new URL. null when that is not what a paste should
 * do: no selection (outside a link), one over several lines or inside code, a selection that
 * is itself a URL (the paste replaces it), or a paste that is not one URL.
 */
export function pasteLink(sel, pasted) {
  const url = String(pasted).trim();
  const { text, start, end } = sel;
  if (!/^https?:\/\/[^\s<>]+$/i.test(url)) return null;
  if (!inCode(text, start)) {
    const r = replaceLinkUrl(sel, url);
    if (r) return r;
  }
  if (start === end) return null;
  const s = text.slice(start, end);
  if (!s.trim() || s.includes('\n') || /^\s*(?:https?:\/\/|www\.)\S*\s*$/i.test(s)) return null;
  if (inCode(text, start) || inCode(text, end)) return null;
  const lead = s.match(/^\s*/)[0];
  const trail = s.slice(lead.length).match(/\s*$/)[0];
  const core = s.slice(lead.length, s.length - trail.length);
  const ins = `${lead}[${core}](${linkDest(url)})${trail}`;
  const p = start + ins.length - trail.length;
  return { text: text.slice(0, start) + ins + text.slice(end), start: p, end: p };
}

/**
 * Pasted Markdown in place of the selection. Blocks (more than one line, or a heading, list,
 * quote, code block, table or rule) get a blank line between them and the text around them,
 * which would otherwise run on into them or they into it; a run of text goes in as it is.
 */
export function insertMarkdown(sel, md) {
  const { text, start, end } = sel;
  let pre = '';
  let post = '';
  if (md.includes('\n') || /^(?:#{1,6} |> |[-+*] |\d+[.)] |```|~~~|\||---$)/.test(md)) {
    const before = text.slice(0, start).replace(/[ \t]+$/, '');
    const after = text.slice(end).replace(/^[ \t]+/, '');
    if (before && !before.endsWith('\n\n')) pre = before.endsWith('\n') ? '\n' : '\n\n';
    if (after && !after.startsWith('\n\n')) post = after.startsWith('\n') ? '\n' : '\n\n';
  }
  const ins = pre + md + post;
  const p = start + pre.length + md.length;
  return { text: text.slice(0, start) + ins + text.slice(end), start: p, end: p };
}

/**
 * Whether an edit the editor is about to take (a `beforeinput` event) is the system rewriting
 * what was typed rather than the user's own edit: macOS's smart quotes and dashes, its text
 * replacements ("omw" → "On my way!"), autocorrection. With *autocorrect* off the editor
 * cancels it. What is known of the edit:
 * - `inputType`, `data`: the event's
 * - `composing`: an input method is composing (dead keys, Japanese, press-and-hold accents):
 *   never stopped
 * - `replaced`: the text the edit replaces, the textarea's selection as the event fires
 * - `chosen`: whether that selection is the user's own, the one last seen when they typed,
 *   clicked or selected. Chrome on macOS makes a substitution by selecting what was just
 *   typed (the `"`) and inserting text over it (`“`), with no keystroke in between: a
 *   selection nobody made.
 * - `picked`: whether the context menu was opened since the user last typed. A spelling
 *   suggestion chosen there arrives as `insertReplacementText`, as Safari's substitutions do.
 */
export function isSubstitution({ inputType, data = '', composing = false, replaced = '', chosen = true, picked = false }) {
  if (composing) return false;
  if (inputType === 'insertReplacementText') return !picked;
  if (inputType !== 'insertText' || !replaced || chosen || data === replaced) return false;
  // an accent put on the letter just typed (press-and-hold "e" for "é") is the user's choice
  const bare = (s) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '');
  return bare(data) !== bare(replaced);
}
