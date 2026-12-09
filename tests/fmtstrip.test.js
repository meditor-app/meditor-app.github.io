// The formatting strip on narrow screens (fmtstrip.js): which edges have more past them, and
// how far up it goes to rest on the on-screen keyboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrollEdges, dockShift } from '../src/fmtstrip.js';

test('the edges with more past them', () => {
  // all of it fits (or is not a strip at all: display: contents measures 0)
  assert.deepEqual(scrollEdges(0, 600, 600), { left: false, right: false });
  assert.deepEqual(scrollEdges(0, 0, 0), { left: false, right: false });
  assert.deepEqual(scrollEdges(0, 600, 601.5), { left: false, right: false }); // (a fraction of a pixel, zoomed)
  // at the start, in the middle, at the end
  assert.deepEqual(scrollEdges(0, 233, 732), { left: false, right: true });
  assert.deepEqual(scrollEdges(120, 233, 732), { left: true, right: true });
  assert.deepEqual(scrollEdges(499, 233, 732), { left: true, right: false });
  assert.deepEqual(scrollEdges(498.4, 233, 732), { left: true, right: false });
  assert.deepEqual(scrollEdges(1, 233, 732), { left: false, right: true });
});

test('docked: moved up by what the keyboard covers of the page, never down', () => {
  // Safari: the page 844 px high, the keyboard over its lower 344
  assert.equal(dockShift(844, { offsetTop: 0, height: 500 }), 344);
  // … and the visible part scrolled down the page by 120
  assert.equal(dockShift(844, { offsetTop: 120, height: 500 }), 224);
  // Chrome on Android: the page shrunk to what is visible already
  assert.equal(dockShift(500, { offsetTop: 0, height: 500 }), 0);
  assert.equal(dockShift(480, { offsetTop: 0, height: 500 }), 0);
  assert.equal(dockShift(844.4, { offsetTop: 0, height: 500.1 }), 344);
});
