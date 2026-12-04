// Editing GitHub-flavoured Markdown tables: finding the table around the caret, padding its
// columns, moving between cells, adding and removing rows and columns. Pure, like edit.js:
// each command takes {text, start, end} and returns a new one (or null when the caret is not
// in a table), and the page applies it like any other edit.
//
// A table is read as markdown.js reads it: a header row, the delimiter row under it with as
// many cells, then the rows up to a blank line (here: up to a line without a `|`). Every
// unescaped `|` ends a cell, inside a code span too, as on GitHub (write `\|` there); a
// cell's text is kept exactly as written, so formatting never changes what the table shows.
// Columns are padded to the widest cell, counting East Asian wide characters and emoji as two
// columns (as a monospaced font draws them) and combining marks as none; cells are aligned as
// their column's `:--`, `:-:`, `--:` say.

import { inFence } from './edit.js';

const DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

// ---------------------------------------------------------------- widths

const segmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter() : null;

function wide(cp) {
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0x303e) || (cp >= 0x3041 && cp <= 0x33ff)
    || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0xa000 && cp <= 0xa4cf)
    || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f)
    || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f)
    || (cp >= 0x1f680 && cp <= 0x1f6ff) || (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x1fa70 && cp <= 0x1faff)
    || (cp >= 0x20000 && cp <= 0x3fffd);
}

/** How many columns `s` takes in a monospaced font. */
export function strWidth(s) {
  let w = 0;
  const parts = segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
  for (const g of parts) {
    const cp = g.codePointAt(0);
    if (/^[\p{Mn}\p{Me}\p{Cf}]/u.test(g)) continue;
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) continue;
    w += wide(cp) || g.includes('️') ? 2 : 1;
  }
  return w;
}

// ---------------------------------------------------------------- reading a table

/**
 * The cells of a row, as markdown.js splits it: [{text, from, to}] with `from`/`to` the
 * offsets of the cell (between its pipes) in the line, and `text` its trimmed content.
 */
export function splitCells(line) {
  let a = line.match(/^[ \t]*/)[0].length;
  let b = line.replace(/[ \t]+$/, '').length;
  if (line[a] === '|') a++;
  if (b > a && line[b - 1] === '|' && line[b - 2] !== '\\') b--;
  const cells = [];
  let from = a;
  const push = (to) => {
    const raw = line.slice(from, to);
    const lead = raw.match(/^[ \t]*/)[0].length;
    cells.push({ text: raw.trim(), from, to, at: from + lead });
  };
  for (let k = a; k < b; k++) {
    if (line[k] === '\\' && line[k + 1] === '|') { k++; continue; }
    if (line[k] === '|') { push(k); from = k + 1; }
  }
  push(b);
  return cells;
}

const alignOf = (c) => {
  const l = c.startsWith(':');
  const r = c.endsWith(':');
  return l && r ? 'center' : r ? 'right' : l ? 'left' : '';
};

/**
 * The table the caret is in: {from, to, indent, rows (cell texts: the header first), align,
 * line (of the caret: 0 the header, 1 the delimiter row, 2… the rows), col, off (the caret's
 * offset in its cell's text)}; null when it is in none.
 */
export function findTable(text, pos) {
  const starts = [0];
  for (let k = text.indexOf('\n'); k >= 0; k = text.indexOf('\n', k + 1)) starts.push(k + 1);
  const lineAt = (i) => text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] - 1 : text.length);
  let L = 0;
  for (let lo = 0, hi = starts.length - 1; lo <= hi;) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= pos) { L = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const isRow = (i) => i >= 0 && i < starts.length && lineAt(i).includes('|') && lineAt(i).trim() !== '';
  const isDelim = (i) => i > 0 && i < starts.length && DELIM.test(lineAt(i)) && isRow(i - 1)
    && splitCells(lineAt(i - 1)).length === splitCells(lineAt(i)).length;
  if (!isRow(L) && !isDelim(L)) return null;
  // the delimiter row: under the caret's line, or at it, or above it over rows
  let d = -1;
  if (isDelim(L + 1)) d = L + 1;
  else {
    for (let i = L; i > 0 && L - i < 5000; i--) {
      if (isDelim(i)) { d = i; break; }
      if (!isRow(i)) break;
    }
  }
  if (d < 0 || inFence(text, starts[d - 1])) return null;
  let last = d;
  while (isRow(last + 1)) last++;
  if (L < d - 1 || L > last) return null;
  const header = lineAt(d - 1);
  const indent = header.match(/^[ \t]*/)[0];
  const rows = [];
  for (let i = d - 1; i <= last; i++) if (i !== d) rows.push(splitCells(lineAt(i)).map((c) => c.text));
  const align = splitCells(lineAt(d)).map((c) => alignOf(c.text));
  // the caret's cell, and where in it
  const line = lineAt(L);
  const x = pos - starts[L];
  const cells = splitCells(line);
  let col = cells.findIndex((c) => x <= c.to);
  if (col < 0) col = cells.length - 1;
  const c = cells[col];
  const off = Math.max(0, Math.min(c.text.length, x - c.at));
  const to = last + 1 < starts.length ? starts[last + 1] - 1 : text.length;
  return { from: starts[d - 1], to, indent, rows, align, line: L - (d - 1), col, off };
}

// ---------------------------------------------------------------- writing one

/**
 * A table's lines, padded: `rows` the cell texts (the header first), `align` one per column.
 * Returns {text, cells}: cells[line][col] = {at, len}, where each cell's text starts in `text`.
 */
function render(rows, align, indent = '') {
  const n = align.length;
  const widths = [];
  for (const r of rows) {
    r.forEach((c, k) => { widths[k] = Math.max(widths[k] ?? (k < n ? 3 : 1), strWidth(c)); });
  }
  for (let k = 0; k < n; k++) widths[k] = Math.max(widths[k] ?? 3, 3);
  const lines = [];
  const cells = [];
  let at = 0;
  const emit = (texts, aligns) => {
    let s = indent + '|';
    const pos = [];
    texts.forEach((t, k) => {
      const gap = widths[k] - strWidth(t);
      const a = aligns[k];
      const left = a === 'right' ? gap : a === 'center' ? Math.floor(gap / 2) : 0;
      s += ' ' + ' '.repeat(left);
      pos.push({ at: at + s.length, len: t.length });
      s += t + ' '.repeat(gap - left) + ' |';
    });
    lines.push(s);
    cells.push(pos);
    at += s.length + 1;
  };
  const full = (r) => (r.length >= n ? r : [...r, ...Array(n - r.length).fill('')]);
  emit(full(rows[0]), align);
  const delim = align.map((a, k) => {
    const w = widths[k];
    if (a === 'center') return ':' + '-'.repeat(w - 2) + ':';
    if (a === 'right') return '-'.repeat(w - 1) + ':';
    if (a === 'left') return ':' + '-'.repeat(w - 1);
    return '-'.repeat(w);
  });
  emit(delim, []);
  // the delimiter cells hold nothing to select: the caret goes to their start
  cells[1] = cells[1].map((c) => ({ at: c.at, len: 0 }));
  for (const r of rows.slice(1)) emit(full(r), align);
  return { text: lines.join('\n'), cells };
}

/** Table rows (cell texts, the header first) as padded GFM, for htmlmd.js. */
export function formatRows(rows, align) {
  return render(rows, align).text;
}

/** The table `t` written back into `text`, with the caret (or the selection) in cell [line, col]. */
function put(text, t, line, col, { off = 0, select = false } = {}) {
  const r = render(t.rows, t.align, t.indent);
  const row = r.cells[Math.max(0, Math.min(line, r.cells.length - 1))];
  const cell = row[Math.max(0, Math.min(col, row.length - 1))];
  const s = t.from + cell.at + (select ? 0 : Math.min(off, cell.len));
  return { text: text.slice(0, t.from) + r.text + text.slice(t.to), start: s, end: select ? s + cell.len : s };
}

/** The table index of a rendered line (0 the header, 1 the delimiter, 2… rows): its row in t.rows. */
const rowOf = (line) => (line === 0 ? 0 : line - 1);

// ---------------------------------------------------------------- the commands

/** Pads the table's columns; the caret stays in its cell. */
export function formatTable(sel) {
  const t = findTable(sel.text, sel.start);
  return t && put(sel.text, t, t.line, t.col, { off: t.off });
}

/**
 * Tab / Shift+Tab in a table: formats it and selects the next (previous) cell's text, row
 * after row. Tab in the last cell adds a row; Shift+Tab in the first stays there.
 */
export function nextCell(sel, back = false) {
  const t = findTable(sel.text, sel.start);
  if (!t) return null;
  const n = t.align.length;
  let line = t.line;
  let col = Math.min(t.col, n - 1);
  if (back) {
    if (line === 1) col = n - 1; // the delimiter row: to the header's last cell
    else if (col > 0) col--;
    else if (line > 0) col = n - 1;
    if (line === 1 || (t.col === 0 && line > 0)) line = line <= 2 ? 0 : line - 1;
  } else if (line !== 1 && col + 1 < n) col++;
  else {
    line = line <= 1 ? 2 : line + 1;
    col = 0;
    if (line > t.rows.length) t.rows.push(Array(n).fill(''));
  }
  return put(sel.text, t, line, col, { select: true });
}

/**
 * Enter at the end of a table's last line: a new row, the caret in its first cell. On an
 * empty last row (anywhere in it) it ends the table instead: the row is taken out, the
 * caret left on its line, now blank, as Enter on an empty list item ends the list. null
 * elsewhere: Enter there does what it always does (and Shift+Enter always does).
 */
export function tableEnter(sel) {
  const { text, start, end } = sel;
  if (start !== end) return null;
  const t = findTable(text, start);
  if (!t || t.line !== t.rows.length) return null;
  const empty = t.line >= 2 && t.rows.at(-1).every((c) => !c);
  if (!empty && start !== t.to) return null;
  if (empty) {
    const r = render(t.rows.slice(0, -1), t.align, t.indent);
    const out = text.slice(0, t.from) + r.text + '\n' + text.slice(t.to);
    const p = t.from + r.text.length + 1;
    return { text: out, start: p, end: p };
  }
  t.rows.push(Array(t.align.length).fill(''));
  return put(text, t, t.rows.length, 0);
}

/** A new, empty row under the caret's (the first row, from the header), the caret in it. */
export function addRow(sel) {
  const t = findTable(sel.text, sel.start);
  if (!t) return null;
  const at = t.line <= 1 ? 1 : rowOf(t.line) + 1;
  t.rows.splice(at, 0, Array(t.align.length).fill(''));
  return put(sel.text, t, at + 1, t.line === 1 ? 0 : t.col);
}

/** Removes the caret's row (not the header). */
export function removeRow(sel) {
  const t = findTable(sel.text, sel.start);
  if (!t || t.line < 2) return null;
  const at = rowOf(t.line);
  t.rows.splice(at, 1);
  return put(sel.text, t, t.rows.length > 1 ? Math.min(t.line, t.rows.length) : 0, t.col);
}

/** A new, empty column after the caret's, the caret in it. */
export function addColumn(sel) {
  const t = findTable(sel.text, sel.start);
  if (!t) return null;
  const at = Math.min(t.col, t.align.length - 1) + 1;
  for (const r of t.rows) if (r.length >= at) r.splice(at, 0, '');
  t.align.splice(at, 0, '');
  return put(sel.text, t, t.line, at);
}

/** Removes the caret's column (not the last one left). */
export function removeColumn(sel) {
  const t = findTable(sel.text, sel.start);
  if (!t || t.align.length < 2 || t.col >= t.align.length) return null;
  for (const r of t.rows) if (r.length > t.col) r.splice(t.col, 1);
  t.align.splice(t.col, 1);
  return put(sel.text, t, t.line, Math.min(t.col, t.align.length - 1));
}

/** Whether the caret is in a table (for the toolbar's table button). */
export const inTable = (sel) => !!findTable(sel.text, sel.start);
