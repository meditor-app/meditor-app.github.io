import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge3, findConflicts, theirsLabel } from '../src/diff.js';

const L = (...ls) => ls.map((l) => `${l}\n`).join('');
const SHA = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
const m3 = (base, mine, theirs) => merge3(base, mine, theirs, { theirsSha: SHA });
const conflict = (mine, theirs) => `<<<<<<< mine\n${mine}=======\n${theirs}>>>>>>> GitHub (1a2b3c4)\n`;

test('one side unchanged: the other side wins', () => {
  const base = L('a', 'b', 'c');
  const other = L('a', 'B', 'c', 'd');
  assert.deepEqual(m3(base, base, other), { text: other, conflicts: [] });
  assert.deepEqual(m3(base, other, base), { text: other, conflicts: [] });
  assert.deepEqual(m3(base, base, base), { text: base, conflicts: [] });
});

test('identical edits are taken once', () => {
  const base = L('a', 'b', 'c');
  const both = L('a', 'X', 'c', 'new');
  assert.deepEqual(m3(base, both, both), { text: both, conflicts: [] });
});

test('edits to different places merge cleanly', () => {
  const base = L('1', '2', '3', '4', '5', '6', '7');
  const mine = L('1', 'two', '3', '4', '5', '6', '7');
  const theirs = L('1', '2', '3', '4', '5', 'six', '7', '8');
  assert.deepEqual(m3(base, mine, theirs), { text: L('1', 'two', '3', '4', '5', 'six', '7', '8'), conflicts: [] });
  // one side deletes, the other inserts elsewhere
  assert.equal(m3(base, L('1', '2', '5', '6', '7'), L('0', '1', '2', '3', '4', '5', '6', '7')).text, L('0', '1', '2', '5', '6', '7'));
});

test('edits to adjacent lines conflict, as in git', () => {
  const base = L('a', 'b', 'c', 'd');
  const r = m3(base, L('a', 'B', 'c', 'd'), L('a', 'b', 'C', 'd'));
  assert.equal(r.text, `a\n${conflict(L('B', 'c'), L('b', 'C'))}d\n`);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].line, 1);
  assert.equal(r.conflicts[0].base, L('b', 'c'));
  // an insertion right after a line the other side changed
  const r2 = m3(base, L('a', 'B', 'c', 'd'), L('a', 'b', 'new', 'c', 'd'));
  assert.equal(r2.conflicts.length, 1);
  // with one unchanged line between them, they do not
  assert.deepEqual(m3(base, L('A', 'b', 'c', 'd'), L('a', 'b', 'C', 'd')), { text: L('A', 'b', 'C', 'd'), conflicts: [] });
});

test('overlapping edits conflict, with the lines both agree on outside the markers', () => {
  const base = L('a', 'b', 'c');
  const r = m3(base, L('a', 'mine', 'c'), L('a', 'theirs', 'c'));
  assert.equal(r.text, `a\n${conflict('mine\n', 'theirs\n')}c\n`);
  assert.deepEqual(r.conflicts, [{ line: 1, base: 'b\n', mine: 'mine\n', theirs: 'theirs\n' }]);
  // both rewrote b..d, agreeing on the first and last new line
  const r2 = m3(L('a', 'b', 'c', 'd', 'e'), L('a', 'same', 'x', 'end', 'e'), L('a', 'same', 'y', 'z', 'end', 'e'));
  assert.equal(r2.text, `a\nsame\n${conflict('x\n', 'y\nz\n')}end\ne\n`);
  assert.equal(r2.conflicts[0].line, 2);
  // a deletion against an edit of the same line
  const r3 = m3(base, L('a', 'c'), L('a', 'B', 'c'));
  assert.equal(r3.text, `a\n${conflict('', 'B\n')}c\n`);
});

test('several conflicts, each with its line in the merged text', () => {
  const base = L('1', '2', '3', '4', '5', '6', '7', '8', '9');
  const r = m3(base, L('1', 'a', '3', '4', '5', '6', '7', 'b', '9'), L('1', 'A', '3', '4', '5', '6', '7', 'B', '9'));
  assert.equal(r.conflicts.length, 2);
  const lines = r.text.split('\n');
  for (const c of r.conflicts) assert.equal(lines[c.line], '<<<<<<< mine');
  assert.deepEqual(findConflicts(r.text).map((c) => r.text.slice(c.start, c.end).split('\n')[1]), ['a', 'b']);
});

test('insertions at the start and the end', () => {
  const base = L('a', 'b', 'c');
  assert.equal(m3(base, L('top', 'a', 'b', 'c'), L('a', 'b', 'c', 'bottom')).text, L('top', 'a', 'b', 'c', 'bottom'));
  // both insert at the start: a conflict, unless they insert the same
  assert.equal(m3(base, L('x', 'a', 'b', 'c'), L('y', 'a', 'b', 'c')).text, `${conflict('x\n', 'y\n')}a\nb\nc\n`);
  assert.equal(m3(base, L('x', 'a', 'b', 'c'), L('x', 'a', 'b', 'c')).text, L('x', 'a', 'b', 'c'));
  assert.equal(m3(base, L('a', 'b', 'c', 'x'), L('a', 'b', 'c', 'y')).text, `a\nb\nc\n${conflict('x\n', 'y\n')}`);
});

test('deletions', () => {
  const base = L('a', 'b', 'c', 'd', 'e');
  assert.equal(m3(base, L('b', 'c', 'd', 'e'), L('a', 'b', 'c', 'd')).text, L('b', 'c', 'd'));
  // both delete the same lines
  assert.deepEqual(m3(base, L('a', 'e'), L('a', 'e')), { text: L('a', 'e'), conflicts: [] });
  // everything deleted on one side, nothing changed on the other
  assert.equal(m3(base, '', base).text, '');
});

test('empty texts', () => {
  assert.deepEqual(m3('', '', ''), { text: '', conflicts: [] });
  assert.deepEqual(m3('', 'new\n', ''), { text: 'new\n', conflicts: [] });
  assert.deepEqual(m3('', '', 'new\n'), { text: 'new\n', conflicts: [] });
  // a file both created (the draft was of a new file, and someone committed one meanwhile)
  assert.equal(m3('', 'mine\n', 'theirs\n').text, conflict('mine\n', 'theirs\n'));
  assert.deepEqual(m3('', 'same\n', 'same\n'), { text: 'same\n', conflicts: [] });
});

test('the final newline', () => {
  // one side drops it, the other edits elsewhere
  assert.deepEqual(m3(L('a', 'b', 'c'), 'a\nb\nc', L('A', 'b', 'c')), { text: 'A\nb\nc', conflicts: [] });
  assert.deepEqual(m3('a\nb\nc', 'A\nb\nc', 'a\nb\nc\n'), { text: 'A\nb\nc\n', conflicts: [] });
  // a conflict over a last line without one still has its markers on lines of their own
  const r = m3('a\nb', 'a\nmine', 'a\ntheirs');
  assert.equal(r.text, '<<<<<<< mine\nmine\n=======\ntheirs\n>>>>>>> GitHub (1a2b3c4)'.replace('<<<', 'a\n<<<'));
  assert.equal(m3('a\nb', 'a\nmine', 'a\ntheirs\n').text, 'a\n<<<<<<< mine\nmine\n=======\ntheirs\n>>>>>>> GitHub (1a2b3c4)\n');
});

test('CRLF texts merge, and keep CRLF', () => {
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  const base = L('1', '2', '3', '4', '5');
  const r = m3(crlf(base), crlf(L('one', '2', '3', '4', '5')), crlf(L('1', '2', '3', '4', 'five')));
  assert.deepEqual(r, { text: crlf(L('one', '2', '3', '4', 'five')), conflicts: [] });
  // the base or GitHub's side in another line ending changes nothing
  assert.equal(m3(base, crlf(L('one', '2', '3', '4', '5')), L('1', '2', '3', '4', 'five')).text, crlf(L('one', '2', '3', '4', 'five')));
  // the markers get CRLF too
  assert.equal(m3(crlf(base), crlf(L('1', 'x', '3', '4', '5')), crlf(L('1', 'y', '3', '4', '5'))).text,
    crlf(`1\n${conflict('x\n', 'y\n')}3\n4\n5\n`));
});

test('repeated lines are aligned so that a clean merge stays clean', () => {
  const base = L('}', '}', '}', 'x', '}', '}');
  assert.equal(m3(base, L('}', '}', '}', 'x', '}', '}', 'end'), L('start', '}', '}', '}', 'x', '}', '}')).text,
    L('start', '}', '}', '}', 'x', '}', '}', 'end'));
});

// a small pseudo-random generator, so that a failure can be repeated
function rng(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x80000000;
  };
}

test('random edits: an unchanged side gives the other back, and far-apart edits both apply', () => {
  const rand = rng(42);
  const pick = (n) => Math.floor(rand() * n);
  const edit = (ls) => {
    const out = [...ls];
    for (let k = pick(6); k > 0; k--) {
      const at = pick(out.length + 1);
      const r = pick(3);
      if (r === 0) out.splice(at, 0, `n${pick(5)}`);
      else if (r === 1) out.splice(at, 1);
      else out.splice(at, 1, `c${pick(5)}`);
    }
    return out;
  };
  for (let t = 0; t < 300; t++) {
    const base = Array.from({ length: pick(30) }, () => `l${pick(6)}`);
    const x = edit(base);
    const bt = L(...base);
    assert.deepEqual(m3(bt, L(...x), bt), { text: L(...x), conflicts: [] });
    assert.deepEqual(m3(bt, bt, L(...x)), { text: L(...x), conflicts: [] });
    // edits to the first and the second half of a base with a unique separator line
    const head = base.slice(0, 10);
    const tail = base.slice(10);
    const b2 = [...head, 'SEP-1', 'SEP-2', ...tail];
    const eh = edit(head);
    const et = edit(tail);
    assert.deepEqual(m3(L(...b2), L(...eh, 'SEP-1', 'SEP-2', ...tail), L(...head, 'SEP-1', 'SEP-2', ...et)),
      { text: L(...eh, 'SEP-1', 'SEP-2', ...et), conflicts: [] });
    // whatever the edits, every line is either merged or inside a conflict's markers
    const r = m3(bt, L(...edit(base)), L(...edit(base)));
    assert.equal(findConflicts(r.text).length, r.conflicts.length);
  }
});

test('a large file with many edits on both sides merges quickly', () => {
  const n = 100000;
  const base = Array.from({ length: n }, (_, i) => `line ${i}`);
  const mine = base.map((l, i) => (i % 10 === 0 ? `mine ${i}` : l));
  const theirs = base.map((l, i) => (i % 10 === 5 ? `theirs ${i}` : l)).filter((_, i) => i % 10 !== 7);
  const t0 = performance.now();
  const r = m3(L(...base), L(...mine), L(...theirs));
  const ms = performance.now() - t0;
  assert.equal(r.conflicts.length, 0);
  assert.equal(r.text, L(...base.map((l, i) => (i % 10 === 0 ? `mine ${i}` : i % 10 === 5 ? `theirs ${i}` : l)).filter((_, i) => i % 10 !== 7)));
  assert.ok(ms < 2000, `took ${ms} ms`);
});

test('a large file of repeated lines with edits throughout merges quickly', () => {
  const n = 100000;
  const base = Array.from({ length: n }, (_, i) => `line ${i % 1000} of the file`);
  const mine = [...base];
  const theirs = [...base];
  for (let i = 0; i < n; i += 5000) mine[i] = `mine ${i}`;
  for (let i = 2500; i < n; i += 5000) theirs[i] = `theirs ${i}`;
  const t0 = performance.now();
  const r = m3(L(...base), L(...mine), L(...theirs));
  const ms = performance.now() - t0;
  assert.equal(r.conflicts.length, 0);
  const out = r.text.split('\n');
  assert.equal(out[0], 'mine 0');
  assert.equal(out[2500], 'theirs 2500');
  assert.equal(out.length, n + 1);
  assert.ok(ms < 2000, `took ${ms} ms`);
});

test('two unrelated large texts are merged in bounded time', () => {
  const rand = rng(7);
  const mk = () => Array.from({ length: 20000 }, () => `${Math.floor(rand() * 1e9)}`);
  const t0 = performance.now();
  const r = m3(L(...mk()), L(...mk()), L(...mk()));
  const ms = performance.now() - t0;
  assert.equal(r.conflicts.length, 1);
  assert.ok(ms < 3000, `took ${ms} ms`);
});

test('findConflicts finds what is left of the markers', () => {
  const text = `a\n${conflict('x\n', 'y\n')}b\n`;
  const [c] = findConflicts(text);
  assert.equal(text.slice(c.start, c.end), conflict('x\n', 'y\n').slice(0, -1));
  // a marker whose block was half deleted still counts
  assert.equal(findConflicts('a\n<<<<<<< mine\nx\n').length, 1);
  assert.equal(findConflicts('x\n>>>>>>> GitHub (1a2b3c4)\nb').length, 1);
  // other markers (a git merge's, in a document about git) do not
  assert.deepEqual(findConflicts('<<<<<<< HEAD\nx\n=======\ny\n>>>>>>> main\n'), []);
  assert.deepEqual(findConflicts('text <<<<<<< mine\n'), []);
  assert.equal(theirsLabel(SHA), 'GitHub (1a2b3c4)');
});
