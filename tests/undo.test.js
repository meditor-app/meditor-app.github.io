import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UndoHistory, diffSpan, undoShortcut } from '../src/undo.js';

let clock = 0;
const now = () => clock;

/** Types `s` one character at a time at the end, `gap` ms apart. */
function type(h, s, gap = 50) {
  for (const ch of s) {
    clock += gap;
    h.record(h.text + ch, 'insertText');
  }
}

const apply = (text, e) => text.slice(0, e.at) + e.insert + text.slice(e.at + e.remove);

test('the span that differs', () => {
  assert.deepEqual(diffSpan('abc', 'abXc'), { at: 2, del: '', ins: 'X' });
  assert.deepEqual(diffSpan('abc', 'ac'), { at: 1, del: 'b', ins: '' });
  assert.deepEqual(diffSpan('aaa', 'aaaa'), { at: 3, del: '', ins: 'a' });
  assert.deepEqual(diffSpan('hello', 'HELLO'), { at: 0, del: 'hello', ins: 'HELLO' });
  assert.deepEqual(diffSpan('same', 'same'), { at: 4, del: '', ins: '' });
});

/** diffSpan as it was before hints (#132): the full scan, the reference. */
function fullSpan(a, b) {
  let p = 0;
  const n = Math.min(a.length, b.length);
  while (p < n && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { at: p, del: a.slice(p, a.length - s), ins: b.slice(p, b.length - s) };
}

test('a hint (the caret) gives the same span as the full scan, right or wrong', () => {
  // a small seeded generator: the same edits every run
  let seed = 132;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const alphabets = ['ab', 'a b\n', 'abcdefgh \n', 'aaaaaaaaab', 'čšř a\n😀'];
  const word = (abc, len) => Array.from({ length: len }, () => abc[rnd(abc.length)]).join('');
  for (let i = 0; i < 20000; i++) {
    const abc = alphabets[i % alphabets.length];
    const a = word(abc, rnd(i % 7 ? 40 : 600));
    // an edit: replace [x, y) by an insertion (typing, a paste, a deletion, a replacement)
    const x = rnd(a.length + 1);
    const y = Math.min(a.length, x + (rnd(3) ? rnd(3) : rnd(200)));
    const ins = word(abc, rnd(3) ? rnd(3) : rnd(200));
    const b = a.slice(0, x) + ins + a.slice(y);
    const caret = x + ins.length;
    // the caret, the caret off by a little or a lot, nonsense
    for (const hint of [caret, caret - 1, caret + 1, x, rnd(b.length + 1), rnd(b.length + 1), -1, b.length + 5, 1.5, undefined]) {
      assert.deepEqual(diffSpan(a, b, hint), fullSpan(a, b), JSON.stringify({ a, b, hint }));
    }
  }
  // text that is long enough for the growing window
  const long = 'lorem ipsum dolor '.repeat(5000);
  for (const [x, y, ins] of [[40000, 40000, 'x'], [40000, 40001, ''], [100, 89000, 'Y'], [0, 0, 'a'], [long.length, long.length, '!'], [50, 60, 'z'.repeat(3000)]]) {
    const b = long.slice(0, x) + ins + long.slice(y);
    for (const hint of [x + ins.length, x, 0, b.length]) assert.deepEqual(diffSpan(long, b, hint), fullSpan(long, b));
  }
});

test('with the caret as a hint, a keystroke in a long text is not a scan of it in JavaScript', () => {
  const a = 'Some words, a line of them.\n'.repeat(50000); // 1.4 MB
  const at = a.length >> 1;
  const b = a.slice(0, at) + 'x' + a.slice(at);
  const best = (f) => {
    let ms = Infinity;
    for (let r = 0; r < 5; r++) {
      const t = performance.now();
      for (let i = 0; i < 4; i++) f();
      ms = Math.min(ms, performance.now() - t);
    }
    return ms;
  };
  const full = best(() => fullSpan(a, b));
  const hinted = best(() => diffSpan(a, b, at + 1));
  // (about 80 times as fast here: native compares; the margin is for a busy machine)
  assert.ok(hinted * 5 < full, `hinted ${hinted.toFixed(2)} ms, full ${full.toFixed(2)} ms`);
});

test('typing is undone a word at a time, and redone', () => {
  const h = new UndoHistory({ now });
  h.reset('# T\n');
  type(h, 'one two');
  assert.equal(h.text, '# T\none two');
  let e = h.undo();
  assert.equal(e.text, '# T\none ');
  assert.equal(apply('# T\none two', e), '# T\none ');
  assert.deepEqual(e.select, [8, 8]);
  e = h.undo();
  assert.equal(e.text, '# T\n');
  assert.equal(h.undo(), null);
  assert.ok(h.canRedo);
  e = h.redo();
  assert.equal(e.text, '# T\none ');
  assert.deepEqual(e.select, [8, 8], 'the caret after what came back');
  e = h.redo();
  assert.equal(e.text, '# T\none two');
  assert.equal(h.redo(), null);
});

test('a pause, a jump elsewhere, or another kind of edit starts a new step', () => {
  const h = new UndoHistory({ now, pause: 1000 });
  h.reset('');
  type(h, 'ab');
  type(h, 'c', 2000); // after a pause
  type(h, 'd'); // quick: joins it
  assert.equal(h.done.length, 2);
  clock += 10;
  h.record('Xabcd', 'insertText'); // elsewhere
  assert.equal(h.done.length, 3);
  clock += 10;
  h.record('Xabc', 'deleteContentBackward');
  clock += 10;
  h.record('Xab', 'deleteContentBackward');
  assert.equal(h.done.length, 4, 'backspaces join');
  assert.equal(h.undo().text, 'Xabcd');
  // meditor's own edits (bold, a table) are steps of their own
  clock += 10;
  h.record('**Xabcd**');
  clock += 10;
  h.record('***Xabcd***');
  assert.equal(h.done.length, 5);
  assert.equal(h.undo().text, '**Xabcd**');
});

test('undoing a deletion selects what comes back; an edit after an undo drops the redo', () => {
  const h = new UndoHistory({ now });
  h.reset('keep this line\n');
  clock += 10;
  h.record('keep line\n', 'deleteContentBackward');
  const e = h.undo();
  assert.equal(e.text, 'keep this line\n');
  assert.deepEqual(e.select, [5, 10]);
  assert.equal(e.insert, 'this ');
  clock += 10;
  h.record('keep this line\nmore', 'insertText');
  assert.equal(h.canRedo, false);
  // forward deletes join too
  h.reset('abcdef');
  clock += 10;
  h.record('acdef', 'deleteContentForward');
  clock += 10;
  h.record('adef', 'deleteContentForward');
  assert.equal(h.done.length, 1);
  assert.equal(h.undo().text, 'abcdef');
});

test('the history is bounded, by steps and by size', () => {
  const h = new UndoHistory({ now, limit: 3, pause: 0 });
  h.reset('');
  for (const s of ['a', 'ab', 'abc', 'abcd', 'abcde']) { clock += 10; h.record(s); }
  assert.equal(h.done.length, 3);
  const big = new UndoHistory({ now, chars: 100 });
  big.reset('');
  clock += 10;
  big.record('x'.repeat(60));
  clock += 10;
  big.record('x'.repeat(60) + 'y'.repeat(60));
  assert.equal(big.done.length, 1, 'the oldest went');
  assert.equal(big.undo().text, 'x'.repeat(60));
  assert.equal(big.undo(), null);
});

test('nothing changed, nothing recorded; reset forgets', () => {
  const h = new UndoHistory({ now });
  h.reset('a');
  h.record('a', 'insertText');
  assert.equal(h.canUndo, false);
  h.record('ab', 'insertText');
  h.reset('other');
  assert.equal(h.canUndo, false);
  assert.equal(h.text, 'other');
});

const key = (k, mods = {}, code = '') => ({ key: k, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('undo and redo keys, on a Mac and elsewhere, on any layout', () => {
  assert.equal(undoShortcut(key('z', { ctrlKey: true }, 'KeyZ')), 'undo');
  assert.equal(undoShortcut(key('Z', { ctrlKey: true, shiftKey: true }, 'KeyZ')), 'redo');
  assert.equal(undoShortcut(key('y', { ctrlKey: true }, 'KeyY')), 'redo');
  assert.equal(undoShortcut(key('z', { ctrlKey: true, altKey: true }, 'KeyZ')), null);
  assert.equal(undoShortcut(key('z', { metaKey: true }, 'KeyZ'), true), 'undo');
  assert.equal(undoShortcut(key('z', { metaKey: true, shiftKey: true }, 'KeyZ'), true), 'redo');
  assert.equal(undoShortcut(key('y', { metaKey: true }, 'KeyY'), true), null);
  assert.equal(undoShortcut(key('z', { ctrlKey: true }, 'KeyZ'), true), null, 'Ctrl+Z is not undo on a Mac');
  // QWERTZ: the key that says z, wherever it is
  assert.equal(undoShortcut(key('z', { ctrlKey: true }, 'KeyY')), 'undo');
  assert.equal(undoShortcut(key('y', { ctrlKey: true }, 'KeyZ')), 'redo');
  // a layout without Latin letters: by its place
  assert.equal(undoShortcut(key('я', { ctrlKey: true }, 'KeyZ')), 'undo');
  assert.equal(undoShortcut(key('a', { ctrlKey: true }, 'KeyA')), null);
});
