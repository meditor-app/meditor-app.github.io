import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tabListKey, treeKey } from '../src/listkeys.js';

const k = (key, mods = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('tabs: ←/→ move the focus around the ends, Home and End to the first and last, Delete closes (#130)', () => {
  assert.deepEqual(tabListKey(k('ArrowRight'), 0, 3), { focus: 1 });
  assert.deepEqual(tabListKey(k('ArrowRight'), 2, 3), { focus: 0 });
  assert.deepEqual(tabListKey(k('ArrowLeft'), 0, 3), { focus: 2 });
  assert.deepEqual(tabListKey(k('ArrowLeft'), 2, 3), { focus: 1 });
  assert.deepEqual(tabListKey(k('Home'), 2, 3), { focus: 0 });
  assert.deepEqual(tabListKey(k('End'), 0, 3), { focus: 2 });
  assert.deepEqual(tabListKey(k('ArrowRight'), 0, 1), { focus: 0 });
  assert.deepEqual(tabListKey(k('Delete'), 1, 3), { close: true });
  // Enter and Space are the button's own; a modifier is another shortcut's (Ctrl+PageUp, Alt+→)
  for (const key of ['Enter', ' ', 'ArrowUp', 'ArrowDown', 'a', 'Tab']) assert.equal(tabListKey(k(key), 1, 3), null, key);
  for (const m of ['ctrlKey', 'metaKey', 'altKey']) assert.equal(tabListKey(k('ArrowRight', { [m]: true }), 1, 3), null, m);
  assert.deepEqual(tabListKey(k('ArrowRight', { shiftKey: true }), 1, 3), { focus: 2 });
  // no tab focused, or none at all
  assert.equal(tabListKey(k('ArrowRight'), -1, 3), null);
  assert.equal(tabListKey(k('Home'), 0, 0), null);
});

test('file list: ↑/↓, Home, End; → opens a directory, then goes in; ← closes it, then goes up (#130)', () => {
  const file = { dir: false, open: false, inDir: true, file: true };
  const closed = { dir: true, open: false, inDir: false, file: false };
  const open = { dir: true, open: true, inDir: true, file: false };
  assert.deepEqual(treeKey(k('ArrowDown'), file), { to: 'next' });
  assert.deepEqual(treeKey(k('ArrowUp'), file), { to: 'prev' });
  assert.deepEqual(treeKey(k('Home'), file), { to: 'first' });
  assert.deepEqual(treeKey(k('End'), closed), { to: 'last' });
  assert.deepEqual(treeKey(k('ArrowRight'), closed), { toggle: true });
  assert.deepEqual(treeKey(k('ArrowRight'), open), { to: 'child' });
  assert.equal(treeKey(k('ArrowRight'), file), null);
  assert.deepEqual(treeKey(k('ArrowLeft'), open), { toggle: true });
  assert.deepEqual(treeKey(k('ArrowLeft'), file), { to: 'parent' });
  assert.equal(treeKey(k('ArrowLeft'), closed), null, 'at the top: nowhere to go');
  assert.equal(treeKey(k('ArrowLeft'), { ...file, inDir: false }), null);
  // a closed directory inside another: ← goes up to it
  assert.deepEqual(treeKey(k('ArrowLeft'), { ...closed, inDir: true }), { to: 'parent' });
  // F2 and Delete: a file that can be renamed and deleted only
  assert.deepEqual(treeKey(k('F2'), file), { act: 'move' });
  assert.deepEqual(treeKey(k('Delete'), file), { act: 'delete' });
  assert.equal(treeKey(k('F2'), { ...file, file: false }), null);
  assert.equal(treeKey(k('Delete'), open), null);
  // Enter is the button's own; a modifier is another shortcut's
  assert.equal(treeKey(k('Enter'), file), null);
  assert.equal(treeKey(k('ArrowDown', { ctrlKey: true }), file), null);
  assert.equal(treeKey(k('Home', { altKey: true }), file), null);
});
