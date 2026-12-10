import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeHunks, indexBase, hunksIn, hunkAt, stepHunk, describeHunk, revertHunk, markBox } from '../src/changemarks.js';

/** A small random number generator, the same at each run. */
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** A random text of short lines from a small alphabet (so that lines repeat), and an edit of it. */
function randomPair(r) {
  const word = () => 'abcde'[Math.floor(r() * 5)];
  const a = Array.from({ length: Math.floor(r() * 30) }, word);
  const b = a.slice();
  for (let k = Math.floor(r() * 8); k > 0; k--) {
    const at = Math.floor(r() * (b.length + 1));
    const what = r();
    if (what < 0.35) b.splice(at, 0, word());
    else if (what < 0.7) b.splice(at, 1);
    else b.splice(at, 1, word());
  }
  return [a.join('\n'), b.join('\n')];
}

// ---------------------------------------------------------------- the gutter's hunks

const BASE = 'one\ntwo\nthree\nfour\nfive\nsix\n';

test('changeHunks: lines added, changed and removed, with the old lines', () => {
  const text = 'zero\none\nTWO\nthree\nfive\nsix\n';
  assert.deepEqual(changeHunks(BASE, text), [
    { kind: 'added', from: 0, to: 1, old: [] },
    { kind: 'changed', from: 2, to: 3, old: ['two'] },
    { kind: 'removed', from: 4, to: 4, old: ['four'] },
  ]);
  // none: the text is its base
  assert.deepEqual(changeHunks(BASE, BASE), []);
  // a base indexed once gives the same
  const ix = indexBase(BASE);
  assert.deepEqual(changeHunks(ix, text), changeHunks(BASE, text));
  assert.deepEqual(changeHunks(ix, 'one\n'), changeHunks(BASE, 'one\n'));
  // an empty base: all of it added; an emptied text: all of it removed
  assert.deepEqual(changeHunks('', 'a\nb'), [{ kind: 'added', from: 0, to: 2, old: [] }]);
  assert.deepEqual(changeHunks('a\nb', ''), [{ kind: 'removed', from: 0, to: 0, old: ['a', 'b'] }]);
  // a line typed after the last line break (the empty last line) changes it
  assert.deepEqual(changeHunks('a\n', 'a\nb'), [{ kind: 'changed', from: 1, to: 2, old: [''] }]);
  // a paragraph added at the end, with its line break
  assert.deepEqual(changeHunks('a\n', 'a\nb\n'), [{ kind: 'added', from: 1, to: 2, old: [] }]);
});

test('changeHunks: 20,000 lines with scattered edits, the base indexed once, in milliseconds', () => {
  const lines = Array.from({ length: 20000 }, (_, i) => `line ${i} of the text, with some words ${i % 97}`);
  const b = lines.slice();
  for (let k = 0; k < 40; k++) b[(k * 4999) % 20000] = `changed ${k}`;
  for (let k = 0; k < 40; k++) b.splice(k * 487 + 3, 0, `inserted ${k}`);
  const ix = indexBase(lines.join('\n'));
  const text = b.join('\n');
  changeHunks(ix, text);
  const t = performance.now();
  const hs = changeHunks(ix, text);
  const ms = performance.now() - t;
  assert.equal(hs.filter((h) => h.kind === 'added').length + hs.filter((h) => h.kind === 'changed').length, hs.length);
  assert.equal(hs.reduce((n, h) => n + h.to - h.from, 0), 80);
  assert.ok(ms < 500, `${ms} ms`);
  // every line different: a small budget gives up soon, all of it changed
  const all = lines.map((l) => `${l}!`).join('\n');
  const t2 = performance.now();
  const whole = changeHunks(ix, all, 1e6);
  assert.ok(performance.now() - t2 < 2000);
  assert.deepEqual(whole.map((h) => [h.kind, h.from, h.to, h.old.length]), [['changed', 0, 20000, 20000]]);
});

const HS = changeHunks(BASE, 'zero\none\nTWO\nthree\nfive\nsix\nseven\n');
// added 0, changed 2, removed at 4, added 6

test('hunksIn: the hunks drawn on a stretch of lines (a removal just below it too)', () => {
  assert.deepEqual(HS.map((h) => `${h.kind}:${h.from}-${h.to}`), ['added:0-1', 'changed:2-3', 'removed:4-4', 'added:6-7']);
  assert.deepEqual(hunksIn(HS, 0, 10), [0, 4]);
  assert.deepEqual(hunksIn(HS, 1, 2), [1, 2]);
  assert.deepEqual(hunksIn(HS, 1, 1), [1, 1]);
  assert.deepEqual(hunksIn(HS, 3, 4), [2, 3]); // (the removal's mark at line 4's top)
  assert.deepEqual(hunksIn(HS, 7, 9), [4, 4]);
  assert.deepEqual(hunksIn([], 0, 9), [0, 0]);
});

test('hunkAt: the hunk at a line; a removal from either line beside it', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((l) => hunkAt(HS, l)), [0, -1, 1, 2, 2, -1, 3, -1]);
});

test('stepHunk: the next and the previous hunk, round the ends', () => {
  assert.equal(stepHunk(HS, 1, 1), 1);
  assert.equal(stepHunk(HS, 2, 1), 2);
  assert.equal(stepHunk(HS, 6, 1), 0);
  assert.equal(stepHunk(HS, 7, 1), 0);
  assert.equal(stepHunk(HS, 1, -1), 0);
  assert.equal(stepHunk(HS, 0, -1), 3);
  assert.equal(stepHunk(HS, 5, -1), 2);
  assert.equal(stepHunk(HS, 9, -1), 3);
  assert.equal(stepHunk([], 3, 1), -1);
});

test('describeHunk: in words', () => {
  assert.deepEqual(HS.map(describeHunk), ['added: line 1', 'changed: line 3, was 1 line', 'removed: 1 line, after line 4', 'added: line 7']);
  assert.equal(describeHunk({ kind: 'changed', from: 2, to: 5, old: ['a', 'b'] }), 'changed: lines 3–5, were 2 lines');
  assert.equal(describeHunk({ kind: 'removed', from: 0, to: 0, old: ['a', 'b'] }), 'removed: 2 lines, at the start');
});

test('revertHunk: each hunk put back alone; all of them, the base again', () => {
  const text = 'zero\none\nTWO\nthree\nfive\nsix\nseven\n';
  assert.deepEqual(revertHunk(text, HS[0]), { text: 'one\nTWO\nthree\nfive\nsix\nseven\n', start: 0, end: 0 });
  assert.deepEqual(revertHunk(text, HS[1]), { text: 'zero\none\ntwo\nthree\nfive\nsix\nseven\n', start: 9, end: 9 });
  assert.deepEqual(revertHunk(text, HS[2]), { text: 'zero\none\nTWO\nthree\nfour\nfive\nsix\nseven\n', start: 19, end: 19 });
  assert.deepEqual(revertHunk(text, HS[3]), { text: 'zero\none\nTWO\nthree\nfive\nsix\n', start: 28, end: 28 });
  // from the last to the first, the others' lines do not move
  let t = text;
  for (const h of [...HS].reverse()) t = revertHunk(t, h).text;
  assert.equal(t, BASE);
  // random texts: every hunk reverted (from the last) gives the base
  const r = rng(99);
  for (let k = 0; k < 500; k++) {
    const [a, b] = randomPair(r);
    let u = b;
    for (const h of changeHunks(a, b).reverse()) u = revertHunk(u, h).text;
    assert.equal(u, a, JSON.stringify([a, b]));
  }
  // the whole text removed, put back
  assert.deepEqual(revertHunk('', changeHunks('a\nb', '')[0]), { text: 'a\nb', start: 0, end: 0 });
});

test('markBox: a bar over all the rows of its lines, a removal a point between two', () => {
  const tops = [14, 34, 74, 94, 114, 134, 154, 174, 194]; // line 1 wraps onto two rows
  assert.deepEqual(markBox(tops, { kind: 'added', from: 0, to: 2 }), { top: 14, height: 60 });
  assert.deepEqual(markBox(tops, { kind: 'changed', from: 1, to: 2 }), { top: 34, height: 40 });
  assert.deepEqual(markBox(tops, { kind: 'removed', from: 4, to: 4 }), { top: 114, height: 0 });
  assert.deepEqual(markBox(tops, { kind: 'removed', from: 8, to: 8 }), { top: 194, height: 0 });
});
