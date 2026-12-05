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
