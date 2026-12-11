import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderJob, splitBlocks, diffBlocks, loadJimbeamer, jimbeamerLoaded } from '../src/renderjob.js';
import { RenderQueue } from '../src/renderqueue.js';
import { renderMarkdown } from '../src/markdown.js';
import { renderDeck } from '../src/jimbeamer.js';
import { renderLatex } from '../src/latex.js';
import { countWords } from '../src/edit.js';
import { bigReadme, bigDeck, bigMaths } from './bigdocs.js';
import { VECTORS } from './xss-vectors.js';
import { assertLinear } from './timing.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const join = (b) => b.open + b.chunks.join('') + b.close;

// ---------------------------------------------------------------- the job

test('a deck\'s job waits for jimbeamer.js, which is loaded on first use', async () => {
  assert.equal(jimbeamerLoaded(), null);
  assert.throws(() => renderJob({ kind: 'jimbeamer', text: '# F\n' }), /not loaded/);
  assert.equal(renderJob({ kind: 'local', text: '# T\n' }).html, renderMarkdown('# T\n'));
  const [a, b] = await Promise.all([loadJimbeamer(), loadJimbeamer()]);
  assert.equal(a, b);
  assert.equal(jimbeamerLoaded(), a);
  assert.equal(a.renderDeck, renderDeck);
});

test('a job renders as the renderers do, with links and images as written', () => {
  const md = '# T\n\n[a](b.md) ![i](pic.png)\n\n<a href="c.md">c</a>\n';
  assert.equal(renderJob({ kind: 'local', text: md }).html, renderMarkdown(md));
  assert.match(renderJob({ kind: 'local', text: md }).html, /href="b\.md".*src="pic\.png"/s);
  const deck = bigDeck(3);
  assert.equal(renderJob({ kind: 'jimbeamer', text: deck }).html, renderDeck(deck));
});

test('raw HTML is sanitised in a job as by the renderers (the XSS corpus)', () => {
  // the page shows a job's HTML as it comes (src/ui/preview.js): it must be the renderers'
  // own, whose sanitising tests/sanitize.test.js checks against this corpus
  for (const v of VECTORS) {
    const { html, blocks } = renderJob({ kind: 'local', text: v });
    assert.equal(html, renderMarkdown(v), v);
    if (blocks) assert.equal(join(blocks), html, v);
  }
});

test('the worker renders jobs and answers with their sequence number', async () => {
  // src/render-worker.js, with the worker's global faked
  const replies = [];
  let onMessage;
  globalThis.self = { addEventListener: (type, fn) => { if (type === 'message') onMessage = fn; }, postMessage: (m) => replies.push(m) };
  await import('../src/render-worker.js');
  onMessage({ data: { seq: 7, kind: 'local', text: '# Hi\n\ntext\n', doc: 'x' } });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].seq, 7);
  assert.equal(join(replies[0].blocks), renderMarkdown('# Hi\n\ntext\n'));
  assert.equal(replies[0].html, undefined); // not twice
  onMessage({ data: { seq: 8, kind: 'local', text: '<div>\n\nunclosed\n' } });
  assert.equal(replies[1].html, renderMarkdown('<div>\n\nunclosed\n'));
  assert.equal(replies[1].blocks, undefined);
  // a LaTeX file (latex.js, which the worker imports at once)
  const tex = '\\documentclass{article}\n\\begin{document}\n\\section{A}\\label{a}\nSee~\\ref{a}.\n\n$x^2$\n\\end{document}\n';
  onMessage({ data: { seq: 12, kind: 'latex', text: tex, doc: 'y' } });
  assert.equal(replies[2].seq, 12);
  assert.equal(join(replies[2].blocks), renderLatex(tex));
  assert.match(join(replies[2].blocks), /<h2 class="ltx-h ltx-section"[^>]*><span class="ltx-secnum">1<\/span>A<\/h2>/);
  // the word count, if asked for (#132), as the page counts them: after the page, once no
  // newer job has come for a moment (only the last one's)
  const long = bigReadme(600);
  replies.length = 0;
  onMessage({ data: { seq: 9, kind: 'local', text: long, words: true } });
  onMessage({ data: { seq: 10, kind: 'jimbeamer', text: bigDeck(5), words: true } });
  assert.deepEqual(replies.map((r) => r.seq), [9, 10]);
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(replies.slice(2), [{ of: 10, words: countWords(bigDeck(5)) }]);
  onMessage({ data: { seq: 11, kind: 'local', text: long, words: true } });
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(replies.slice(4), [{ of: 11, words: countWords(long) }]);
  delete globalThis.self;
  // what the worker may import: the renderers, nothing of the page's
  const imports = [...read('src/render-worker.js').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['./jimbeamer.js', './latex.js', './tikz.js', './renderjob.js', './edit.js']);
});

test('the page puts HTML into the document only sanitised, or as a job of the renderers', () => {
  const ui = read('src/ui/preview.js');
  const sets = [...ui.matchAll(/\bsetHtml\(\w+, ([^;]+)\);/g)].map((m) => m[1]);
  // GitHub's HTML, and the renderers' (read into an inert document first)
  assert.deepEqual(sets, ['sanitizeGithubHtml(html)', 'html']);
  assert.match(ui, /function parse\(html\) \{\n\s+inert \?\?= document\.implementation\.createHTMLDocument\(''\);/);
});

// ---------------------------------------------------------------- blocks

test('the HTML is cut into its top-level blocks, and put together again is the same', () => {
  for (const [text, kind, depth] of [[bigReadme(1500), 'local', 0], [bigMaths(300), 'local', 0], [bigDeck(20), 'jimbeamer', 1],
    ['---\ndocumentclass: article\ntitle: T\n---\n# A\n\ntext\n', 'jimbeamer', 2]]) {
    const { html, blocks } = renderJob({ kind, text });
    assert.ok(blocks, kind);
    assert.equal(join(blocks), html);
    assert.equal(blocks.depth, depth);
    assert.ok(blocks.chunks.length > 2);
    for (const c of blocks.chunks) assert.ok(/^\s*</.test(c), c.slice(0, 40));
  }
  const b = splitBlocks('<h1 data-line="0">a</h1>\n<p data-line="2">b<br>c<img src="x"></p>\n<hr data-line="4">\n');
  assert.deepEqual(b.chunks, ['<h1 data-line="0">a</h1>\n', '<p data-line="2">b<br>c<img src="x"></p>\n', '<hr data-line="4">\n']);
  assert.deepEqual(b.bases, [0, 2, 4]);
  assert.deepEqual(b.keys, ['<h1 data-line="0">a</h1>\n', '<p data-line="0">b<br>c<img src="x"></p>\n', '<hr data-line="0">\n']);
  // text before the first block goes with it; maths may close its own elements
  assert.deepEqual(splitBlocks('x <p>a</p><p><math><mspace width="1em"/></math></p>').chunks, ['x <p>a</p>', '<p><math><mspace width="1em"/></math></p>']);
  // one block in a wrapper: the blocks inside it
  const w = splitBlocks('<div class="w"><p>a</p><p>b</p></div>\n');
  assert.deepEqual([w.open, w.chunks, w.close, w.depth], ['<div class="w">', ['<p>a</p>', '<p>b</p>'], '</div>\n', 1]);
});

test('HTML the browser could read otherwise is not cut up', () => {
  for (const html of ['<div>open', '<p>a</p></div>', '<div/><p>b</p>', '<p><b>a</p><p>b</p>', '<ul><li>a<li>b</ul>', '<p>a<!-- open', '', 'just text']) {
    assert.equal(splitBlocks(html), null, html);
  }
  // nor is a document whose raw HTML leaves an element open (the page renders it whole)
  assert.equal(renderJob({ kind: 'local', text: '<div>\n\n# a\n\nb\n' }).blocks, null);
});

test('a block keeps its key when an edit above moves it; only the blocks edited differ', () => {
  const text = bigReadme(800);
  const old = renderJob({ kind: 'local', text }).blocks;
  // (a blank line after a paragraph, past the middle: an 'x' after a closing fence would open
  // a code block to the end, wherever the README's length puts the middle)
  const at = (text.length >> 1) + text.slice(text.length >> 1).search(/[\w.]\n\n/) + 1;
  const edits = [
    text.slice(0, at) + 'x' + text.slice(at), // a character
    text.slice(0, at) + '\n\nA new paragraph.\n' + text.slice(at), // lines added
    text.slice(0, 200) + text.slice(text.indexOf('\n', 400)), // lines removed
    'Above.\n\n' + text, // everything moves down
    text + '\n\nThe end.\n', // at the end
  ];
  for (const t of edits) {
    const now = renderJob({ kind: 'local', text: t }).blocks;
    const { start, oldEnd, newEnd } = diffBlocks(old.keys, now.keys);
    assert.ok(newEnd - start <= 6 && oldEnd - start <= 6, `${start} ${oldEnd} ${newEnd}`);
    // the page's patch, on strings: the blocks kept, their lines moved, and the new ones
    const shift = (c, d) => c.replace(/ data-line="(\d+)"/g, (_, n) => ` data-line="${+n + d}"`);
    const kept = (i, j) => shift(old.chunks[i], now.bases[j] - old.bases[i]);
    const patched = [
      ...old.chunks.slice(0, start).map((c, i) => kept(i, i)),
      ...now.chunks.slice(start, newEnd),
      ...old.chunks.slice(oldEnd).map((c, k) => kept(oldEnd + k, newEnd + k)),
    ];
    assert.equal(now.open + patched.join('') + now.close, renderMarkdown(t));
  }
});

test('diffBlocks: what changed between the common start and end', () => {
  assert.deepEqual(diffBlocks(['a', 'b', 'c'], ['a', 'b', 'c']), { start: 3, oldEnd: 3, newEnd: 3 });
  assert.deepEqual(diffBlocks(['a', 'b', 'c'], ['a', 'x', 'c']), { start: 1, oldEnd: 2, newEnd: 2 });
  assert.deepEqual(diffBlocks(['a', 'c'], ['a', 'b', 'c']), { start: 1, oldEnd: 1, newEnd: 2 });
  assert.deepEqual(diffBlocks(['a', 'b', 'c'], ['a', 'c']), { start: 1, oldEnd: 2, newEnd: 1 });
  assert.deepEqual(diffBlocks(['a', 'a'], ['a', 'a', 'a']), { start: 2, oldEnd: 2, newEnd: 3 });
  assert.deepEqual(diffBlocks([], ['a']), { start: 0, oldEnd: 0, newEnd: 1 });
});

test('cutting into blocks is linear', () => {
  assertLinear('splitBlocks', (n) => {
    const html = renderMarkdown(bigReadme(n));
    return () => splitBlocks(html);
  }, { n: 4000, k: 10 });
  assertLinear('splitBlocks, deep', (n) => {
    const html = '<div>'.repeat(n) + '</div>'.repeat(n) + '<p>a</p>'.repeat(n);
    return () => splitBlocks(html);
  }, { n: 20000 });
});

test('a long README, a deck and maths render in linear time', () => {
  // (tests/smoke.mjs times typing into them in the browser)
  assertLinear('render a README', (n) => { const t = bigReadme(n); return () => renderJob({ kind: 'local', text: t }); }, { n: 5000, k: 10 });
  assertLinear('render a deck', (n) => { const t = bigDeck(n); return () => renderJob({ kind: 'jimbeamer', text: t }); }, { n: 100, k: 10 });
  assertLinear('render maths', (n) => { const t = bigMaths(n); return () => renderJob({ kind: 'local', text: t }); }, { n: 2000, k: 10 });
});

// ---------------------------------------------------------------- the queue

function fakeWorker() {
  const sent = [];
  const q = new RenderQueue((m) => sent.push(m));
  return { q, sent };
}

test('one job at a time; the newest waits, and replaces any that waited', () => {
  const { q, sent } = fakeWorker();
  q.request({ doc: 'd', text: 'a' });
  q.request({ doc: 'd', text: 'ab' });
  q.request({ doc: 'd', text: 'abc' });
  assert.deepEqual(sent, [{ doc: 'd', text: 'a', seq: 1 }]);
  assert.ok(q.busy);
  // the first reply is still shown (nearer than what is), and the newest job goes out
  assert.deepEqual(q.receive({ seq: 1 }), { doc: 'd', text: 'a' });
  assert.deepEqual(sent.map((m) => m.seq), [1, 3]);
  assert.deepEqual(q.receive({ seq: 3 }), { doc: 'd', text: 'abc' });
  assert.ok(!q.busy);
});

test('a reply to no job in flight is dropped, as is an old document\'s overtaken by another\'s', () => {
  const { q, sent } = fakeWorker();
  q.request({ doc: 'one', text: 'a' });
  assert.equal(q.receive({ seq: 9 }), null);
  assert.equal(q.receive(undefined), null);
  q.request({ doc: 'two', text: 'b' });
  assert.equal(q.receive({ seq: 1 }), null); // one's page, while two is open
  assert.equal(q.receive({ seq: 1 }), null); // twice
  assert.deepEqual(q.receive({ seq: 2 }), { doc: 'two', text: 'b' });
  assert.equal(sent.length, 2);
});

test('who waits for a job goes on once it, or a newer one, is shown', async () => {
  const { q } = fakeWorker();
  const done = [];
  const a = q.request({ doc: 'd' });
  const b = q.request({ doc: 'd' });
  const c = q.request({ doc: 'd' });
  a.done.then(() => done.push('a'));
  b.done.then(() => done.push('b'));
  c.done.then(() => done.push('c'));
  q.receive({ seq: a.seq });
  q.settle(a.seq);
  await null;
  assert.deepEqual(done, ['a']);
  q.receive({ seq: c.seq });
  q.settle(c.seq); // b was never sent: c's result is newer
  await null;
  assert.deepEqual(done.sort(), ['a', 'b', 'c']);
});

test('a worker given up on: the newest job is the page\'s, and nothing more is sent or taken', () => {
  const { q, sent } = fakeWorker();
  q.request({ doc: 'd', text: 'a' });
  q.request({ doc: 'd', text: 'ab' });
  assert.deepEqual(q.abandon(), { seq: 2, job: { doc: 'd', text: 'ab' } });
  assert.equal(q.receive({ seq: 1 }), null);
  q.request({ doc: 'd', text: 'abc' });
  assert.equal(sent.length, 1);
  assert.equal(fakeWorker().q.abandon(), null);
});
