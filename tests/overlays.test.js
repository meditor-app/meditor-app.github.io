import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOverlay, onAt, resolveFrame, overlayClasses } from '../src/overlays.js';
import { renderDeck } from '../src/jimbeamer.js';
import { exportBody } from '../src/export.js';

const I = Infinity;
const ranges = (spec, pauses) => parseOverlay(spec, pauses)?.ranges;

test('an overlay specification: numbers, ranges, lists, open ends', () => {
  assert.deepEqual(ranges('2'), [[2, 2]]);
  assert.deepEqual(ranges('<2>'), [[2, 2]]);
  assert.deepEqual(ranges('2-'), [[2, I]]);
  assert.deepEqual(ranges('-3'), [[1, 3]]);
  assert.deepEqual(ranges('2-4'), [[2, 4]]);
  assert.deepEqual(ranges('1,3'), [[1, 1], [3, 3]]);
  assert.deepEqual(ranges(' 1 , 3-4 , 6- '), [[1, 1], [3, 4], [6, I]]);
  assert.deepEqual(ranges('-'), [[1, I]]);
  // none named: shown on every slide
  assert.equal(ranges(''), null);
  assert.equal(parseOverlay('x y'), null, 'not a specification');
  assert.equal(parseOverlay('<script>'), null);
});

test('+ and . are the frame\'s counter (beamerpauses), + moving it on once per specification', () => {
  assert.deepEqual(parseOverlay('+-', 1), { ranges: [[1, I]], alert: null, next: 2 });
  assert.deepEqual(parseOverlay('+', 3), { ranges: [[3, 3]], alert: null, next: 4 });
  assert.deepEqual(parseOverlay('+(1)-', 2), { ranges: [[3, I]], alert: null, next: 3 });
  assert.deepEqual(parseOverlay('+(-1)-', 3), { ranges: [[2, I]], alert: null, next: 4 });
  assert.deepEqual(parseOverlay('.-', 3), { ranges: [[2, I]], alert: null, next: 3 });
  assert.deepEqual(parseOverlay('.(1)', 3), { ranges: [[3, 3]], alert: null, next: 3 });
  // two +'s in one specification are one slide, and one step of the counter
  assert.deepEqual(parseOverlay('+-|alert@+', 2), { ranges: [[2, I]], alert: [[2, 2]], next: 3 });
  assert.deepEqual(parseOverlay('2', 5).next, 5);
});

test('actions and modes: alert@ alerts; what is for the handout, the article is left out', () => {
  assert.deepEqual(parseOverlay('alert@2'), { ranges: null, alert: [[2, 2]], next: 1 });
  assert.deepEqual(parseOverlay('1- | alert@3'), { ranges: [[1, I]], alert: [[3, 3]], next: 1 });
  assert.deepEqual(parseOverlay('handout:0|beamer:2-').ranges, [[2, I]]);
  assert.equal(parseOverlay('handout:0').ranges, null);
});

test('onAt', () => {
  assert.ok(onAt(null, 7));
  assert.ok(onAt([[2, 4]], 3));
  assert.ok(!onAt([[2, 4]], 5));
  assert.ok(onAt([[1, 1], [3, I]], 9));
  assert.ok(!onAt([[1, 1], [3, I]], 2));
});

test('a frame: pauses and + in order, as many slides as the highest named', () => {
  const r = resolveFrame([
    { mode: 'uncover', spec: '+-' }, // 1-
    { mode: 'uncover', spec: '+-' }, // 2-
    { mode: 'pause' }, // counter 3 → uncovers from 4
    { mode: 'only', spec: '+' }, // 4
    { mode: 'only', spec: '6' },
  ]);
  assert.equal(r.steps, 6);
  assert.deepEqual(r.list.map((x) => x.ranges), [[[1, I]], [[2, I]], [[4, I]], [[4, 4]], [[6, 6]]]);
  assert.equal(resolveFrame([]).steps, 1);
  assert.equal(resolveFrame([{ mode: 'pause' }, { mode: 'pause' }]).steps, 3);
  assert.equal(resolveFrame([{ mode: 'uncover', spec: '-3' }]).steps, 3);
  assert.equal(resolveFrame([{ mode: 'action', spec: 'alert@5' }]).steps, 5);
  assert.equal(resolveFrame([{ mode: 'only', spec: 'nonsense here' }]).list[0].ranges, null);
});

test('the classes of a slide: only takes no room, uncover keeps it, invisible the other way, alt and temporal by branch', () => {
  const at = (mode, spec, step) => overlayClasses({ mode, ...parseOverlay(spec) }, step);
  assert.deepEqual(at('only', '2', 1), [['jb-step-gone'], [], [], []]);
  assert.deepEqual(at('only', '2', 2), [[], [], [], []]);
  assert.deepEqual(at('uncover', '2-', 1)[0], ['jb-step-hidden']);
  assert.deepEqual(at('uncover', '2-', 3)[0], []);
  assert.deepEqual(at('invisible', '2', 2)[0], ['jb-step-hidden']);
  assert.deepEqual(at('invisible', '2', 1)[0], []);
  assert.deepEqual(at('action', '2', 1)[0], ['jb-step-plain']);
  assert.deepEqual(at('action', '2', 2)[0], []);
  assert.deepEqual(at('uncover', '1-|alert@2', 2)[0], ['jb-step-alert']);
  assert.deepEqual(at('alt', '2', 1).slice(1, 3), [['jb-step-gone'], []]);
  assert.deepEqual(at('alt', '2', 2).slice(1, 3), [[], ['jb-step-gone']]);
  assert.deepEqual(at('temporal', '3-4', 2).slice(1), [[], ['jb-step-gone'], ['jb-step-gone']]);
  assert.deepEqual(at('temporal', '3-4', 4).slice(1), [['jb-step-gone'], [], ['jb-step-gone']]);
  assert.deepEqual(at('temporal', '3-4', 5).slice(1), [['jb-step-gone'], ['jb-step-gone'], []]);
  assert.deepEqual(overlayClasses({ mode: 'pause', ranges: [[2, I]], alert: null }, 1)[0], ['jb-step-hidden']);
});

test('a deck marks its overlays for stepping, in the order they come, and looks as before', () => {
  const html = renderDeck([
    '# Steps', '', '- one', '  \\pausex', '- two', '',
    'Text \\only<3>{three}, \\alert<2>{hot}, \\textbf<2>{bold}, \\alt<2>{A}{B}, \\temporal<3>{x}{y}{z}', '',
    '\\begin{itemize}[<+->]', '\\item a', '\\item<5> b', '\\end{itemize}', '',
    '@uncover<4->', 'late', '@end', '',
    '@block<2>{T}', 'in', '@end', '',
    '\\onslide<2->', 'after',
  ].join('\n'));
  const marked = [...html.matchAll(/data-jb-mode="([a-z]+)"(?: data-jb-ov="([^"]*)")?/g)].map((m) => `${m[1]}${m[2] ? ` ${m[2]}` : ''}`);
  assert.deepEqual(marked, ['pause', 'only 3', 'action 2', 'action 2', 'alt 2', 'temporal 3', 'uncover +-', 'uncover 5', 'uncover 4-', 'uncover 2', 'switch 2-']);
  // all at once: the markers as they were; \alt as its LaTeX, \temporal's arguments in a row
  assert.match(html, /<span class="jb-pause-mark" data-jb-mode="pause" title="the next overlay starts here \(\\pausex\)">pause<\/span>/);
  assert.match(html, /<span class="jb-allonly"><code class="jb-tex" title="LaTeX this page does not draw">\\alt&lt;2&gt;\{A\}\{B\}<\/code><\/span><span class="jb-steponly" data-jb-mode="alt" data-jb-ov="2"><span>A<\/span><span>B<\/span><\/span>/);
  assert.match(html, /<span class="jb-allonly"><span class="jb-ovtag">&lt;3&gt;<\/span><span class="jb-ov">x<\/span>yz<\/span>/);
  assert.match(html, /<li data-jb-mode="uncover" data-jb-ov="5"><span class="jb-ovtag">&lt;5&gt;<\/span> b<\/li>/);
  assert.match(html, /<span class="jb-ovtag">&lt;2&gt;<\/span><strong data-jb-mode="action" data-jb-ov="2">bold<\/strong>/);
  // a frame's slides: pause → 2, [<+->] → 2, 3; \item<5> → 5
  const items = [...html.matchAll(/data-jb-mode="([a-z]+)"(?: data-jb-ov="([^"]*)")?/g)].map((m) => ({ mode: m[1], spec: m[2] ?? '' }));
  const r = resolveFrame(items);
  assert.equal(r.steps, 5);
  assert.deepEqual(r.list[6].ranges, [[2, I]]);
  // a document has no slides to step through
  assert.doesNotMatch(renderDeck('---\ndocumentclass: article\n---\n@only<2>\nx\n@end\n\n@block<2>{T}\ny\n@end\n'), /data-jb-mode/);
});

test('an exported page shows a stepped deck all at once: no stepper, no classes of a slide', () => {
  const html = '<section class="jb-frame"><div class="jb-framebody"><p class="jb-step-hidden">a</p><span class="jb-ov jb-step-gone">b</span></div>'
    + '<div class="jb-stepper" role="group"><button type="button">‹</button><span class="jb-stepcount">1/2</span><button type="button">›</button></div></section>';
  assert.equal(exportBody(html), '<section class="jb-frame"><div class="jb-framebody"><p>a</p><span class="jb-ov">b</span></div></section>');
});
