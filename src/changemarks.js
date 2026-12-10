// The change marks of the source's gutter (src/ui/changes.js draws them): the lines of the
// text added, changed or removed against its base (the text as read from GitHub, or from the
// file on this computer), each stretch of them a hunk, with the lines it replaced; the hunks in
// a stretch of lines; the one at the caret, the next and the previous; and the edit that puts
// a hunk's old lines back. Pure.

import { numberedHunks } from './diff.js';

/** A text's lines; '' has none (a new file's base, an emptied text). */
export const linesOf = (t) => (t === '' ? [] : t.split('\n'));

/**
 * @typedef {{kind: 'added'|'changed'|'removed', from: number, to: number, old: string[]}} Hunk
 *   lines [from, to) of the text (0-based; from === to for lines removed: they were before
 *   line `from`), which were the lines `old` of the base
 */

/**
 * A base made ready to compare texts with: its lines, each numbered (equal lines, equal
 * numbers), so that a long document's base is split and numbered once, not after each edit.
 */
export function indexBase(base) {
  const lines = linesOf(base);
  const ids = new Map();
  const nums = Int32Array.from(lines, (l) => {
    let n = ids.get(l);
    if (n === undefined) ids.set(l, (n = ids.size));
    return n;
  });
  return { base, lines, ids, nums };
}

/**
 * The hunks of `text` against `base` (a string, or indexBase's), in order. `budget`: see
 * diff.js lineHunks.
 * @returns {Hunk[]}
 */
export function changeHunks(base, text, budget) {
  const ix = typeof base === 'string' ? indexBase(base) : base;
  const a = ix.lines;
  const b = linesOf(text);
  // (the text's lines the base has not: numbered past the base's, in a map of their own)
  const more = new Map();
  const y = Int32Array.from(b, (l) => {
    let n = ix.ids.get(l);
    if (n === undefined && (n = more.get(l)) === undefined) more.set(l, (n = ix.ids.size + more.size));
    return n;
  });
  return numberedHunks(ix.nums, y, budget).map((h) => ({
    kind: h.o1 === h.o2 ? 'added' : h.b1 === h.b2 ? 'removed' : 'changed',
    from: h.b1,
    to: h.b2,
    old: a.slice(h.o1, h.o2),
  }));
}

/** The last line a hunk is drawn on: its last; a removal, the line after it (where its mark is). */
const lastLine = (h) => (h.to > h.from ? h.to - 1 : h.from);

/**
 * The hunks drawn on lines [first, end) (a removal's mark is at the top of line `from`, so
 * one just below the stretch is drawn too, at its edge): their indices [i, j).
 */
export function hunksIn(hunks, first, end) {
  // (in order, by their lines: the first whose last line is not above `first`)
  let lo = 0;
  let hi = hunks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (lastLine(hunks[mid]) < first) lo = mid + 1; else hi = mid;
  }
  let j = lo;
  while (j < hunks.length && hunks[j].from <= end) j++;
  return [lo, j];
}

/**
 * The hunk at line `line` (0-based): the one it is in, else a removal just above or below it.
 * @returns {number} its index, or -1
 */
export function hunkAt(hunks, line) {
  const [i, j] = hunksIn(hunks, Math.max(0, line - 1), line + 1);
  let near = -1;
  for (let k = i; k < j; k++) {
    const h = hunks[k];
    if (h.from <= line && line < h.to) return k;
    if (h.from === h.to && (h.from === line || h.from === line + 1) && near < 0) near = k;
  }
  return near;
}

/**
 * The hunk to go to from line `line`, `dir` 1 (the next) or -1 (the previous), round the end
 * to the other: its index, or -1 if there is none.
 */
export function stepHunk(hunks, line, dir) {
  const n = hunks.length;
  if (!n) return -1;
  const at = hunkAt(hunks, line);
  if (at >= 0) return (at + dir + n) % n;
  if (dir > 0) {
    const k = hunks.findIndex((h) => h.from > line);
    return k < 0 ? 0 : k;
  }
  const k = hunks.findLastIndex((h) => h.from <= line);
  return k < 0 ? n - 1 : k;
}

const lines = (n) => `${n} line${n === 1 ? '' : 's'}`;
const span = (h) => (h.to - h.from === 1 ? `line ${h.from + 1}` : `lines ${h.from + 1}–${h.to}`);

/** What hunk `h` is, in words ("changed: lines 3–5, were 2 lines"), for its mark's title and its popover. */
export function describeHunk(h) {
  if (h.kind === 'added') return `added: ${span(h)}`;
  if (h.kind === 'changed') return `changed: ${span(h)}, ${h.old.length === 1 ? 'was' : 'were'} ${lines(h.old.length)}`;
  return `removed: ${lines(h.old.length)}, ${h.from ? `after line ${h.from}` : 'at the start'}`;
}

/**
 * The edit that puts hunk `h` of `text` back as it was in the base: {text, start, end} (as
 * editor.js applyEdit takes it), the caret at the start of the lines put back.
 */
export function revertHunk(text, h) {
  const b = linesOf(text);
  const out = [...b.slice(0, h.from), ...h.old, ...b.slice(h.to)];
  const t = out.join('\n');
  let at = 0;
  for (let k = 0; k < h.from && k < out.length; k++) at += out[k].length + 1;
  at = Math.min(at, t.length);
  return { text: t, start: at, end: at };
}

/**
 * Where hunk `h`'s mark is drawn, from the tops of the lines (linetops.js: tops[i] is line i's
 * first row, tops[n] where the text ends): {top, height}; a removal's is a point (height 0)
 * between two lines.
 */
export function markBox(tops, h) {
  const n = tops.length - 1;
  const top = tops[Math.min(h.from, n)] ?? 0;
  if (h.from === h.to) return { top, height: 0 };
  return { top, height: (tops[Math.min(h.to, n)] ?? top) - top };
}
