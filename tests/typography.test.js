// The source's typography (typography.js): its size, font and line width, from the prefs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { typography, typographyVars, stepSize, SIZES, MEASURES, DEFAULT_SIZE } from '../src/typography.js';

test('the prefs: what they ask for, anything unknown at its default', () => {
  assert.deepEqual(typography(), { srcSize: 13.5, srcFont: 'mono', srcMeasure: 0 });
  assert.deepEqual(typography(null), typography());
  assert.deepEqual(typography({ srcSize: 17, srcFont: 'sans', srcMeasure: 80 }), { srcSize: 17, srcFont: 'sans', srcMeasure: 80 });
  // from another version, or edited by hand
  assert.deepEqual(typography({ srcSize: '17', srcFont: 'serif', srcMeasure: -3 }), typography());
  assert.deepEqual(typography({ srcSize: 99, srcMeasure: 81 }), typography());
});

test('a size larger or smaller, within those offered', () => {
  assert.equal(stepSize(13.5, 1), 15);
  assert.equal(stepSize(13.5, -1), 12);
  assert.equal(stepSize(SIZES[0], -1), SIZES[0]);
  assert.equal(stepSize(SIZES.at(-1), 1), SIZES.at(-1));
  assert.equal(stepSize(14, 1), 15); // (unknown: from the default)
  assert.ok(SIZES.includes(DEFAULT_SIZE) && MEASURES.includes(0));
});

test('the CSS variables: none for the defaults, so app.css’s hold', () => {
  assert.deepEqual(typographyVars(typography()), { '--src-size': null, '--src-font': null, '--src-measure': null });
  assert.deepEqual(typographyVars({ srcSize: 17, srcFont: 'sans', srcMeasure: 72 }), { '--src-size': '17px', '--src-font': 'var(--sans)', '--src-measure': '72' });
});

test('app.css lays the source, its coloured copy and its line numbers out by the same variables', () => {
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  // the default size is app.css's own, and every font of the source's takes the variables
  const fonts = [...css.matchAll(/([^{}]+)\{[^{}]*?\bfont:\s*([^;}]+)/g)].filter(([, sel]) => /\.src\b|\.srchltext|\.lngutter|\.srcwrap/.test(sel));
  assert.ok(fonts.length >= 3, `found ${fonts.length}`);
  for (const [, sel, font] of fonts) {
    assert.match(font, new RegExp(`var\\(--src-size, ${DEFAULT_SIZE}px\\)`), `${sel.trim()}: ${font}`);
    assert.match(font, /var\(--src-font, var\(--mono\)\)/, `${sel.trim()}: ${font}`);
  }
  assert.match(css, /\.sources\.measured \.srcwrap \{[^}]*var\(--src-measure\)/);
});
