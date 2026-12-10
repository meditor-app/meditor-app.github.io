import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff, lineHunks } from '../src/diff.js';

// ---------------------------------------------------------------- lineDiff, now on Myers' diff

/** lineDiff as it was (a longest common subsequence, quadratic), to compare the new one with. */
function oldLineDiff(before, after, context = 2) {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const n = am.length;
  const m = bm.length;
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) L[i][j] = am[i] === bm[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  }
  const mid = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) { mid.push({ op: ' ', line: am[i] }); i++; j++; } else if (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1])) { mid.push({ op: '-', line: am[i] }); i++; } else { mid.push({ op: '+', line: bm[j] }); j++; }
  }
  const all = [...a.slice(0, pre).map((line) => ({ op: ' ', line })), ...mid, ...a.slice(a.length - suf).map((line) => ({ op: ' ', line }))];
  const keep = new Uint8Array(all.length);
  all.forEach((d, k) => { if (d.op !== ' ') for (let t = Math.max(0, k - context); t <= Math.min(all.length - 1, k + context); t++) keep[t] = 1; });
  const out = [];
  let skipped = false;
  all.forEach((d, k) => { if (keep[k]) { out.push(d); skipped = false; } else if (!skipped) { out.push({ op: '…', line: '' }); skipped = true; } });
  return out;
}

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

const count = (d, op) => d.filter((x) => x.op === op).length;

test('lineDiff: as small as the old one (a shortest edit), on 2,000 random pairs', () => {
  const r = rng(131);
  let same = 0;
  for (let t = 0; t < 2000; t++) {
    const [a, b] = randomPair(r);
    const mine = lineDiff(a, b, 1000);
    const old = oldLineDiff(a, b, 1000);
    assert.equal(count(mine, '-'), count(old, '-'), JSON.stringify([a, b]));
    assert.equal(count(mine, '+'), count(old, '+'), JSON.stringify([a, b]));
    if (a === b) continue;
    // and it is an edit of one into the other
    const lines = (t2) => (t2 === '' ? [] : t2.split('\n'));
    assert.deepEqual(mine.filter((x) => x.op !== '+').map((x) => x.line), lines(a));
    assert.deepEqual(mine.filter((x) => x.op !== '-').map((x) => x.line), lines(b));
    if (JSON.stringify(mine) === JSON.stringify(old)) same++;
  }
  // (where several shortest edits are, the two may pick different ones: with lines this alike,
  // often; most of them are the same still)
  assert.ok(same > 1000, `${same} of 2,000 the same`);
});

test('lineDiff: the same as the old one, with context, on everyday edits', () => {
  const doc = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  const edits = [
    (d) => { d[10] = 'changed'; },
    (d) => { d.splice(5, 0, 'new', 'lines'); },
    (d) => { d.splice(30, 3); },
    (d) => { d[0] = 'first'; d.splice(20, 1); d.push('end'); },
  ];
  for (const edit of edits) {
    const b = doc.slice();
    edit(b);
    for (const ctx of [0, 1, 2, 3]) assert.deepEqual(lineDiff(doc.join('\n'), b.join('\n'), ctx), oldLineDiff(doc.join('\n'), b.join('\n'), ctx));
  }
});

test('lineDiff: 20,000 lines with scattered edits are aligned line by line, quickly', () => {
  const lines = Array.from({ length: 20000 }, (_, i) => `line ${i} of the text, with some words ${i % 97}`);
  const b = lines.slice();
  for (let k = 0; k < 40; k++) b[(k * 4999) % 20000] = `changed ${k}`;
  b.splice(100, 0, 'inserted');
  b.splice(19000, 2);
  const t = performance.now();
  const d = lineDiff(lines.join('\n'), b.join('\n'));
  const ms = performance.now() - t;
  // (the old one gave up past 4 million cells, and showed every line replaced)
  assert.equal(count(d, '+'), 41);
  assert.equal(count(d, '-'), 42);
  assert.ok(ms < 1000, `${ms} ms`);
});

test('lineHunks: what became what; a budget too small still gives a correct edit', () => {
  assert.deepEqual(lineHunks(['a', 'b', 'c'], ['a', 'x', 'c']), [{ o1: 1, o2: 2, b1: 1, b2: 2 }]);
  assert.deepEqual(lineHunks(['a', 'c'], ['a', 'b', 'c']), [{ o1: 1, o2: 1, b1: 1, b2: 2 }]);
  assert.deepEqual(lineHunks(['a', 'b', 'c'], ['a', 'c']), [{ o1: 1, o2: 2, b1: 1, b2: 1 }]);
  assert.deepEqual(lineHunks([], []), []);
  const r = rng(7);
  for (let t = 0; t < 300; t++) {
    const [a, b] = randomPair(r).map((s) => (s === '' ? [] : s.split('\n')));
    for (const budget of [0, 5, 50, undefined]) {
      // applying the hunks to a gives b
      const out = [];
      let i = 0;
      for (const h of lineHunks(a, b, budget)) {
        out.push(...a.slice(i, h.o1), ...b.slice(h.b1, h.b2));
        assert.ok(h.o1 >= i && h.o2 >= h.o1 && h.b2 >= h.b1);
        i = h.o2;
      }
      out.push(...a.slice(i));
      assert.deepEqual(out, b);
    }
  }
});
