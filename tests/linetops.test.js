import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedLines, patchTops, lineAtY, visibleLines, lineOf, caretAt, gutterDigits, shiftWindow } from '../src/linetops.js';

// a line's height, as a layout would give it: one row of 20 px per 10 characters begun
const height = (l) => 20 * Math.max(1, Math.ceil(l.length / 10));
/** The tops a full measure gives: from the top padding 14, each line's top, and the end. */
const measure = (lines) => {
  const tops = [14];
  for (const l of lines) tops.push(tops[tops.length - 1] + height(l));
  return tops;
};

test('changedLines: the lines an edit touched, from either end', () => {
  assert.deepEqual(changedLines(['a', 'b', 'c'], ['a', 'b', 'c']), { a: 3, oldEnd: 3, newEnd: 3 });
  assert.deepEqual(changedLines(['a', 'b', 'c'], ['a', 'bx', 'c']), { a: 1, oldEnd: 2, newEnd: 2 });
  assert.deepEqual(changedLines(['a', 'b', 'c'], ['a', 'b', '', 'c']), { a: 2, oldEnd: 2, newEnd: 3 }); // Enter
  assert.deepEqual(changedLines(['a', 'b', 'c'], ['a', 'c']), { a: 1, oldEnd: 2, newEnd: 1 });
  // repeated lines: the common ends do not overlap
  assert.deepEqual(changedLines(['x', 'x'], ['x', 'x', 'x']), { a: 2, oldEnd: 2, newEnd: 3 });
  assert.deepEqual(changedLines([], ['a']), { a: 0, oldEnd: 0, newEnd: 1 });
});

test('patchTops: measuring only the changed lines gives what measuring all of them does', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const word = () => 'abcdefghij klmnopqrst uvwxyz'.slice(0, rnd(40));
  let lines = Array.from({ length: 60 }, word);
  let tops = measure(lines);
  for (let k = 0; k < 300; k++) {
    const next = lines.slice();
    const at = rnd(next.length + 1);
    const del = rnd(3);
    next.splice(at, Math.min(del, next.length - at), ...Array.from({ length: rnd(3) }, word));
    if (!next.length) next.push('');
    const { a, oldEnd, newEnd } = changedLines(lines, next);
    tops = patchTops(tops, a, oldEnd, next.slice(a, newEnd).map(height));
    lines = next;
    assert.deepEqual(tops, measure(lines), `after edit ${k}`);
  }
});

test('lineAtY: the line drawn at a height, a wrapped one by its later rows too', () => {
  const tops = [14, 34, 94, 114]; // three lines, the second three rows high
  assert.equal(lineAtY(tops, 0), 0); // (the padding above: the first)
  assert.equal(lineAtY(tops, 14), 0);
  assert.equal(lineAtY(tops, 34), 1);
  assert.equal(lineAtY(tops, 80), 1);
  assert.equal(lineAtY(tops, 94), 2);
  assert.equal(lineAtY(tops, 5000), 2); // (the padding below: the last)
  assert.equal(lineAtY([14, 34], 100), 0);
});

test('visibleLines: the lines a stretch of the panel shows, partly shown ones included', () => {
  const tops = measure(Array.from({ length: 100 }, (_, i) => (i % 10 === 5 ? 'x'.repeat(45) : 'line')));
  assert.deepEqual(visibleLines(tops, 0, 100), [0, 5]);
  // a wrapped line whose first row is above the stretch still shows
  const [first, end] = visibleLines(tops, tops[5] + 50, tops[5] + 400);
  assert.equal(first, 5);
  assert.ok(tops[end - 1] < tops[5] + 400 && (end === 100 || tops[end] >= tops[5] + 400));
  assert.deepEqual(visibleLines(tops, 1e6, 2e6), [99, 100]);
  assert.deepEqual(visibleLines([14], 0, 100), [0, 0]);
  // a large document: found by halving, not by walking
  const big = measure(Array.from({ length: 200000 }, () => 'line'));
  assert.deepEqual(visibleLines(big, big[150000], big[150000] + 400), [150000, 150020]);
});

test('lineOf, caretAt: the caret’s line, as the status bar’s Ln and the emphasised number say', () => {
  const text = 'one\ntwo\n\nfour';
  assert.equal(lineOf(text, 0), 0);
  assert.equal(lineOf(text, 3), 0); // (at the end of a line)
  assert.equal(lineOf(text, 4), 1);
  assert.equal(lineOf(text, 9), 3);
  assert.equal(lineOf(text, text.length), 3);
  assert.equal(caretAt(2, 6, 'forward'), 6);
  assert.equal(caretAt(2, 6, 'none'), 6);
  assert.equal(caretAt(2, 6, 'backward'), 2);
});

test('gutterDigits: as many as the last number takes, two at least', () => {
  assert.equal(gutterDigits(0), 2);
  assert.equal(gutterDigits(9), 2);
  assert.equal(gutterDigits(99), 2);
  assert.equal(gutterDigits(100), 3);
  assert.equal(gutterDigits(5000), 4);
});

test('shiftWindow: the lines drawn, [first, end), after an edit, in the edited text', () => {
  // (lines 100–200 drawn)
  assert.deepEqual(shiftWindow(100, 200, 250, 251, 253), [100, 200]); // below: as it was
  assert.deepEqual(shiftWindow(100, 200, 200, 200, 202), [100, 200]); // right after the last
  assert.deepEqual(shiftWindow(100, 200, 150, 151, 151), [100, 200]); // typing in a line
  assert.deepEqual(shiftWindow(100, 200, 150, 151, 153), [100, 202]); // Enter twice
  assert.deepEqual(shiftWindow(100, 200, 150, 160, 151), [100, 191]); // lines deleted
  assert.deepEqual(shiftWindow(100, 200, 100, 100, 105), [100, 205]); // lines put before the first
  assert.deepEqual(shiftWindow(100, 200, 190, 260, 192), [100, 192]); // past its end: to the edit's
  assert.deepEqual(shiftWindow(100, 200, 199, 200, 230), [100, 230]); // the last line made 31
  assert.deepEqual(shiftWindow(100, 200, 10, 20, 25), [105, 205]); // wholly above: moved
  assert.deepEqual(shiftWindow(100, 200, 10, 100, 12), [12, 112]); // up to the first
  assert.equal(shiftWindow(100, 200, 90, 110, 95), null); // from above into it
  assert.equal(shiftWindow(100, 200, 90, 250, 95), null); // over all of it
  assert.deepEqual(shiftWindow(0, 30, 0, 0, 3), [0, 33]); // a short document drawn whole
  assert.deepEqual(shiftWindow(0, 30, 29, 30, 29), [0, 29]); // its last line deleted
  assert.deepEqual(shiftWindow(5, 5, 0, 10, 3), [5, 5]); // nothing drawn
});
