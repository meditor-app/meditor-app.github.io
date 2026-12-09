// Where the source's lines are drawn, as numbers: the tops that src/ui/scrollsync.js measures
// (tops[i]: line i's first row, in the textarea's scrolled content; tops[n]: where the text
// ends), kept up to date as the text changes, and the lines a stretch of it shows. Pure: the
// measuring itself is scrollsync.js's.

/**
 * The lines that differ between `old` and `lines` (arrays of a text's lines): the first `a`
 * are the same in both, and so are those from `oldEnd` in `old` and `newEnd` in `lines` on.
 */
export function changedLines(old, lines) {
  const n = lines.length;
  const m = old.length;
  let a = 0;
  while (a < n && a < m && lines[a] === old[a]) a++;
  let b = 0;
  while (b < n - a && b < m - a && lines[n - 1 - b] === old[m - 1 - b]) b++;
  return { a, oldEnd: m - b, newEnd: n - b };
}

/**
 * The tops once lines [a, oldEnd) of the text measured as `tops` were replaced by lines whose
 * heights are `heights`: those above stay, those below move by the difference. Nothing moved:
 * `tops` itself.
 */
export function patchTops(tops, a, oldEnd, heights) {
  // (typing within a line that keeps its rows: the same tops, the same array)
  if (heights.length === oldEnd - a && heights.every((h, i) => h === tops[a + i + 1] - tops[a + i])) return tops;
  const out = tops.slice(0, a + 1);
  let y = tops[a];
  for (const h of heights) out.push((y += h));
  const shift = y - tops[oldEnd];
  for (let i = oldEnd + 1; i < tops.length; i++) out.push(tops[i] + shift);
  return out;
}

/** The line drawn at `y` (its first row, or one it wraps onto): the last whose top is at or above it. */
export function lineAtY(tops, y) {
  let lo = 0;
  let hi = tops.length - 2; // (the last entry is the text's end, not a line)
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The lines [first, end) that show, wholly or partly, between `from` and `to`. */
export function visibleLines(tops, from, to) {
  const n = tops.length - 1;
  if (n <= 0) return [0, 0];
  const first = lineAtY(tops, from);
  let end = lineAtY(tops, to) + 1;
  if (end - 1 > first && tops[end - 1] >= to) end--; // (it begins where the stretch ends)
  return [first, Math.max(first, end)];
}

/** The line (0-based) that position `pos` of `text` is on: counted, not split, in a long text. */
export function lineOf(text, pos) {
  let n = 0;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** Where the caret of a selection is: at its end, or, made backwards (Shift+←, a drag upwards), at its start. */
export const caretAt = (start, end, direction) => (direction === 'backward' ? start : end);

/** How many digits the numbers of a text of `n` lines take (two at least: the gutter's width changes seldom). */
export const gutterDigits = (n) => Math.max(2, String(Math.max(1, n)).length);

/**
 * Where a stretch of lines drawn, [first, end), is once lines [a, oldEnd) were replaced by
 * [a, newEnd): the same, if the edit is below it; longer or shorter by the lines it added or
 * took, if it begins in it (and reaching to newEnd at least, if it reached past its end); moved
 * with the lines, if it is wholly above it. An edit that begins above it and reaches into it
 * leaves nothing of it worth keeping: `null`.
 */
export function shiftWindow(first, end, a, oldEnd, newEnd) {
  const delta = newEnd - oldEnd;
  if (end <= first || a >= end) return [first, end];
  if (a >= first) return [first, oldEnd >= end ? newEnd : end + delta];
  if (oldEnd <= first) return [first + delta, end + delta];
  return null;
}
