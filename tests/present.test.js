import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentAction, swipeAction, frameAtLine, move, pageOf, clock, infoLine } from '../src/present.js';

const key = (k, mods = {}) => presentAction({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('presenting: the keys', () => {
  for (const k of ['ArrowRight', 'ArrowDown', ' ', 'PageDown', 'Enter']) assert.equal(key(k), 'next', k);
  for (const k of ['ArrowLeft', 'ArrowUp', 'Backspace', 'PageUp']) assert.equal(key(k), 'prev', k);
  assert.equal(key(' ', { shiftKey: true }), 'prev');
  assert.equal(key('Home'), 'first');
  assert.equal(key('End'), 'last');
  assert.equal(key('Escape'), 'exit');
  assert.equal(key('n'), 'info');
  assert.equal(key('x'), null);
  // (with Ctrl, Alt or ⌘: the browser's, or the system's)
  assert.equal(key('ArrowRight', { ctrlKey: true }), null);
  assert.equal(key('n', { metaKey: true }), null);
  assert.equal(key('Home', { altKey: true }), null);
});

test('presenting: a swipe', () => {
  assert.equal(swipeAction(-120, 10), 'next');
  assert.equal(swipeAction(120, -20), 'prev');
  assert.equal(swipeAction(-20, 0), null); // a tap
  assert.equal(swipeAction(-80, 100), null); // scrolling, rather
});

test('presenting: it starts at the frame the caret is in', () => {
  const lines = [0, 3, 12, 20];
  assert.equal(frameAtLine(lines, 0), 0);
  assert.equal(frameAtLine(lines, 5), 1);
  assert.equal(frameAtLine(lines, 12), 2);
  assert.equal(frameAtLine(lines, 99), 3);
  assert.equal(frameAtLine([NaN, 4, NaN], 10), 1);
  assert.equal(frameAtLine([5, 9], 1), 0); // (before the first frame: the first)
  assert.equal(frameAtLine([], 3), 0);
});

test('presenting: steps go through a frame’s overlays, then on to the next frame', () => {
  const counts = [1, 3, 2];
  let p = { frame: 0, step: 1 };
  const seen = [];
  for (let i = 0; i < 8; i++) {
    seen.push(`${p.frame}.${p.step}`);
    p = move(p, counts, 'next');
  }
  assert.deepEqual(seen, ['0.1', '1.1', '1.2', '1.3', '2.1', '2.2', '2.2', '2.2']);
  // back: into the frame before at its last slide
  assert.deepEqual(move({ frame: 2, step: 1 }, counts, 'prev'), { frame: 1, step: 3 });
  assert.deepEqual(move({ frame: 1, step: 2 }, counts, 'prev'), { frame: 1, step: 1 });
  assert.deepEqual(move({ frame: 0, step: 1 }, counts, 'prev'), { frame: 0, step: 1 });
  assert.deepEqual(move({ frame: 1, step: 2 }, counts, 'first'), { frame: 0, step: 1 });
  assert.deepEqual(move({ frame: 0, step: 1 }, counts, 'last'), { frame: 2, step: 2 });
  // a place out of range (the deck changed) is brought into it
  assert.deepEqual(move({ frame: 9, step: 9 }, counts, 'stay'), { frame: 2, step: 2 });
  assert.deepEqual(move({ frame: 0, step: 1 }, [], 'next'), { frame: 0, step: 1 });
});

test('presenting: the page of the PDF, the clock, the strip', () => {
  const counts = [1, 3, 2];
  assert.deepEqual(pageOf({ frame: 0, step: 1 }, counts), { page: 1, pages: 6 });
  assert.deepEqual(pageOf({ frame: 1, step: 3 }, counts), { page: 4, pages: 6 });
  assert.deepEqual(pageOf({ frame: 2, step: 2 }, counts), { page: 6, pages: 6 });
  assert.equal(clock(0), '0:00');
  assert.equal(clock(7900), '0:07');
  assert.equal(clock(754000), '12:34');
  assert.equal(clock(3723000), '1:02:03');
  assert.equal(infoLine({ frame: 1, step: 2 }, counts, 65000), 'slide 2 / 3 · overlay 2 / 3 · 1:05');
  assert.equal(infoLine({ frame: 0, step: 1 }, counts, 0), 'slide 1 / 3 · 0:00');
});
