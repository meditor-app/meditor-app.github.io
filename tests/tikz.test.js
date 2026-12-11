import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as tikz from '../src/tikz.js';
import { renderLatex } from '../src/latex.js';

const { renderTikz, _test } = tikz;
const { picture, evalExpr, readText, compass, expandList, arrowSpec, tipKind, mixture, paintOf } = _test;

const CM = 28.452756;
const near = (a, b, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);
const nearP = (p, q, eps = 0.05) => { near(p[0], q[0], eps); near(p[1], q[1], eps); };
const count = (svg, tag) => (svg.match(new RegExp(`<${tag}[ >]`, 'g')) ?? []).length;
const paths = (pic) => pic.items.filter((i) => i.kind === 'path');
const texts = (pic) => pic.items.filter((i) => i.kind === 'text');
const textOf = (item) => item.n.text.lines.map((l) => l.runs.map((r) => r.t).join('')).join('\n');

// ---- numbers and coordinates

test('expressions: numbers, units, arithmetic, functions', () => {
  assert.deepEqual(evalExpr('2'), { v: 2, unit: false });
  near(evalExpr('1cm').v, CM);
  near(evalExpr('10mm').v, CM);
  near(evalExpr('1in').v, 72.27);
  near(evalExpr('2*3+1').v, 7);
  near(evalExpr('-(1+2)/3').v, -1);
  near(evalExpr('sin(30)').v, 0.5);
  near(evalExpr('sqrt(16)+2^3').v, 12);
  near(evalExpr('2em').v, 20);
  assert.equal(evalExpr('q0'), null);
  assert.equal(evalExpr('1+'), null);
  assert.equal(evalExpr('((((1'), null);
});

test('coordinates: cm by default, units, polar, named nodes and anchors, relative, calc, perpendicular', () => {
  const pic = picture(String.raw`
    \coordinate (a) at (1,2);
    \coordinate (b) at (30:2);
    \coordinate (c) at (10pt, 1mm);
    \node[draw, minimum width=2cm, minimum height=1cm, inner sep=0pt] (n) at (4,0) {};
    \coordinate (m) at ($(a)!0.5!(n)$);
    \coordinate (s) at ($(a) + (1,0)$);
    \coordinate (p) at (a |- n);
    \coordinate (q) at (n.north east);
    \coordinate (r) at (n.90);
    \draw (0,0) -- ++(1,0) -- ++(0,1) -- +(1,1) -- +(2,0);`);
  const at = (k) => [pic.nodes.get(k).x, pic.nodes.get(k).y];
  nearP(at('a'), [CM, 2 * CM]);
  nearP(at('b'), [2 * CM * Math.cos(Math.PI / 6), 2 * CM * 0.5]);
  nearP(at('c'), [10, CM / 10]);
  nearP(at('m'), [2.5 * CM, CM]);
  nearP(at('s'), [2 * CM, 2 * CM]);
  nearP(at('p'), [CM, 0]);
  nearP(at('q'), [5 * CM + 0.2, 0.5 * CM + 0.2]);
  nearP(at('r'), [4 * CM, 0.5 * CM + 0.2]);
  // ++ moves on, + is from the last point given otherwise
  const segs = paths(pic)[0].subs[0].segs.map((g) => g.p);
  nearP(segs[0], [CM, 0]);
  nearP(segs[1], [CM, CM]);
  nearP(segs[2], [2 * CM, 2 * CM]);
  nearP(segs[3], [3 * CM, CM]);
});

test('scale, x, y, shift and scopes transform coordinates, not node sizes', () => {
  const pic = picture(String.raw`
    \begin{scope}[xshift=1cm, scale=2]
      \node[draw] (a) at (1,1) {x};
      \begin{scope}[x=2cm] \coordinate (b) at (1,0); \end{scope}
    \end{scope}
    \node[draw] (c) at (1,1) {x};`, { options: 'y=0.5cm' });
  nearP([pic.nodes.get('a').x, pic.nodes.get('a').y], [3 * CM, CM]);
  nearP([pic.nodes.get('b').x, pic.nodes.get('b').y], [5 * CM, 0]);
  nearP([pic.nodes.get('c').x, pic.nodes.get('c').y], [CM, 0.5 * CM]);
  near(pic.nodes.get('a').w, pic.nodes.get('c').w);
});

// ---- nodes and the automata library

test('states: circles of 2.5em at least; accepting is a double circle; text sizes a rectangle', () => {
  const pic = picture(String.raw`\node[state] (a) {$q_0$}; \node[state, accepting] (b) at (3,0) {$q_1$}; \node[draw] (c) at (0,3) {Hello world};`);
  const a = pic.nodes.get('a');
  assert.equal(a.shape, 'circle');
  near(a.r, 12.5);
  const c = pic.nodes.get('c');
  assert.equal(c.shape, 'rectangle');
  assert.ok(c.w > 50 && c.w < 70 && c.h > 14 && c.h < 18, `${c.w} × ${c.h}`);
  const svg = renderTikz(String.raw`\node[state] (a) {$q_0$}; \node[state, accepting] (b) at (3,0) {$q_1$};`).svg;
  assert.equal(count(svg, 'circle'), 3);
  assert.match(svg, /<circle cx="85.36" cy="0" r="12.5"[^>]*\/><circle cx="85.36" cy="0" r="10.3"/);
  // a long text makes the circle bigger
  const big = picture(String.raw`\node[state] (a) {$q_{\mathit{long name}}$};`).nodes.get('a');
  assert.ok(big.r > 15, big.r);
});

test('positioning: right=of, above right=of, right=2cm of, on grid, and the old right of=', () => {
  const pic = picture(String.raw`
    \node[state] (q0) {};
    \node[state, right=of q0] (q1) {};
    \node[state, above right=of q1] (q2) {};
    \node[state, below=1cm of q0] (q3) {};
    \node[state, right=1cm and 2cm of q3] (q4) {};`, { options: 'node distance=2cm' });
  const P = (k) => [pic.nodes.get(k).x, pic.nodes.get(k).y];
  const r = 12.5 + 0.2; // (and half the line: outer sep)
  nearP(P('q1'), [2 * r + 2 * CM, 0]);
  nearP(P('q2'), [P('q1')[0] + r * Math.SQRT1_2 * 2 + 2 * CM * Math.SQRT1_2, r * Math.SQRT1_2 * 2 + 2 * CM * Math.SQRT1_2], 0.1);
  nearP(P('q3'), [0, -(2 * r + CM)]);
  nearP(P('q4'), [2 * r + 2 * CM, P('q3')[1]]);
  const grid = picture(String.raw`\node[state] (a) {}; \node[state] (b) [right=of a] {}; \node[state] (c) [below right=of a] {}; \node (d) [above of=a] {};`,
    { options: 'node distance=2cm, on grid' });
  nearP([grid.nodes.get('b').x, grid.nodes.get('b').y], [2 * CM, 0]);
  nearP([grid.nodes.get('c').x, grid.nodes.get('c').y], [2 * CM * Math.SQRT1_2, -2 * CM * Math.SQRT1_2]);
  nearP([grid.nodes.get('d').x, grid.nodes.get('d').y], [0, 2 * CM]);
});

test('initial: an arrow to the border from 3ex away, its text beyond it (where, text, none)', () => {
  const pic = picture(String.raw`\node[state, initial] (a) {}; \node[state, initial, initial where=above, initial text=] (b) at (3,0) {};`);
  const [left, above] = paths(pic);
  nearP(left.subs[0].start, [-12.7 - 12.9, 0]);
  near(left.subs[0].segs[0].p[1], 0);
  assert.ok(left.subs[0].segs[0].p[0] > -12.7 - 6 && left.subs[0].segs[0].p[0] < -12.7, 'the line ends at the tip');
  assert.equal(left.tips.length, 1);
  const start = texts(pic).find((t) => textOf(t) === 'start');
  assert.ok(start && start.n.x + start.n.w / 2 <= -25.5 && start.n.x + start.n.w / 2 >= -25.7, 'start, to the left of the arrow');
  nearP(above.subs[0].start, [3 * CM, 12.7 + 12.9]);
  assert.equal(texts(pic).length, 1, 'no text for initial text=');
  // accepting by arrow
  const acc = picture(String.raw`\node[state, accepting by arrow, accepting] (a) {};`);
  nearP(paths(acc)[0].subs[0].start, [12.7, 0]);
  // a filled state's arrow is a line, not filled
  const filled = picture(String.raw`\node[state, initial, accepting by arrow, accepting] (a) {};`, { options: 'every state/.style={fill=blue!10}' });
  assert.deepEqual(paths(filled).map((p) => p.st.fill), [false, false]);
});

test('lines between nodes start and end on their borders (circle, rectangle), not their centres', () => {
  const pic = picture(String.raw`
    \node[state] (a) at (0,0) {}; \node[state] (b) at (3,4) {};
    \node[draw, minimum width=2cm, minimum height=1cm, inner sep=0pt] (r) at (6,0) {};
    \draw (a) -- (b); \draw (a) -- (r); \draw (r) -- (6,3);`);
  const [ab, ar, rup] = paths(pic).map((p) => p.subs[0].segs[0]);
  nearP(ab.from, [12.7 * 0.6, 12.7 * 0.8]);
  nearP(ab.p, [3 * CM - 12.7 * 0.6, 4 * CM - 12.7 * 0.8]);
  nearP(ar.p, [6 * CM - CM - 0.2, 0]);
  nearP(rup.from, [6 * CM, 0.5 * CM + 0.2]);
});

test('to: bend left/right, in/out and looseness put the control points as TikZ does', () => {
  const pic = picture(String.raw`\draw (0,0) to[bend left] (2,0); \draw (0,0) to[bend right=45] (2,0); \draw (0,0) to[out=90, in=180, looseness=2] (2,2);`);
  const [l, r, io] = paths(pic).map((p) => p.subs[0].segs[0]);
  const k = 0.3915 * 2 * CM;
  assert.equal(l.type, 'C');
  nearP(l.c1, [k * Math.cos(Math.PI / 6), k * 0.5]);
  nearP(l.c2, [2 * CM - k * Math.cos(Math.PI / 6), k * 0.5]);
  nearP(r.c1, [k * Math.SQRT1_2, -k * Math.SQRT1_2]);
  const d = Math.hypot(2 * CM, 2 * CM) * 0.3915 * 2;
  nearP(io.c1, [0, d]);
  nearP(io.c2, [2 * CM - d, 2 * CM]);
});

test('loops: from the border at out to the border at in, as far as looseness 8 (at least 5mm) takes them', () => {
  const pic = picture(String.raw`\node[state] (a) {}; \path (a) edge[loop above] node {x} () (a) edge[loop right] (a);`);
  const [above, right] = paths(pic).map((p) => p.subs[0].segs[0]);
  const r = 12.7;
  const s = [r * Math.cos(105 * Math.PI / 180), r * Math.sin(105 * Math.PI / 180)];
  const e = [r * Math.cos(75 * Math.PI / 180), r * Math.sin(75 * Math.PI / 180)];
  nearP(above.from, s);
  nearP(above.p, e);
  const L = Math.max(5 * CM / 10, 0.3915 * 8 * Math.hypot(e[0] - s[0], e[1] - s[1]));
  nearP(above.c1, [s[0] + L * Math.cos(105 * Math.PI / 180), s[1] + L * Math.sin(105 * Math.PI / 180)]);
  // its label above the loop's top
  const x = texts(pic).find((t) => textOf(t) === 'x');
  assert.ok(x.n.y - x.n.h / 2 >= 0.75 * (s[1] + L * Math.sin(105 * Math.PI / 180)) - 0.1, 'the label above the loop');
  assert.ok(right.c1[0] > r && right.c2[0] > r, 'loop right goes right');
});

test('edge labels: auto on the left of the direction, swap on the right; above, below, pos, midway', () => {
  const pic = picture(String.raw`
    \coordinate (a) at (0,0); \coordinate (b) at (4,0);
    \path[->] (a) edge node {l} (b) (a) edge node[swap] {r} (b) (b) edge node {back} (a) (a) edge node[below] {u} (b);
    \draw (0,2) -- node[pos=0.25, above] {p} (4,2);
    \draw (0,-2) -- (4,-2) node[midway, above] {m};`, { options: 'auto' });
  const T = (s) => texts(pic).find((t) => textOf(t) === s).n;
  assert.ok(T('l').y > 0 && Math.abs(T('l').x - 2 * CM) < 0.1, 'auto: left of the direction (above)');
  assert.ok(T('r').y < 0, 'swap: below');
  assert.ok(T('back').y < 0, 'from right to left, left is below');
  assert.ok(T('u').y < 0, 'below');
  near(T('p').x, CM);
  assert.ok(T('p').y > 2 * CM);
  near(T('m').x, 2 * CM);
  // the label's near side touches the line (its anchor), its inner sep the gap
  near(T('l').y - T('l').h / 2, 0);
  // bent edges: the label on the outside of the bend
  const bent = picture(String.raw`\node[state] (a) {}; \node[state] (b) at (3,0) {}; \path (a) edge[bend left] node {t} (b) (b) edge[bend left] node {s} (a);`, { options: 'auto' });
  const t = texts(bent).find((x) => textOf(x) === 't').n;
  const s = texts(bent).find((x) => textOf(x) === 's').n;
  assert.ok(t.y > 0.3 * CM && s.y < -0.3 * CM, `${t.y} ${s.y}`);
});

test('arrows: ->, <-, <->, -latex, -{Stealth[…]}, >=stealth; shorten > moves the tip back', () => {
  assert.deepEqual(arrowSpec('->'), [null, 'default']);
  assert.deepEqual(arrowSpec('<->'), ['default', 'default']);
  assert.deepEqual(arrowSpec('-latex'), [null, 'latex']);
  assert.deepEqual(arrowSpec('-{Stealth[length=3mm]}'), [null, 'stealth']);
  assert.deepEqual(arrowSpec('|-|'), ['bar', 'bar']);
  assert.equal(arrowSpec('bend-left'), null);
  assert.equal(tipKind("stealth'"), 'stealth');
  const pic = picture(String.raw`\draw[->] (0,0) -- (1,0); \draw[<->, >=latex] (0,1) -- (1,1); \draw[-{Stealth}, shorten >=2pt] (0,2) -- (1,2); \draw (0,3) -- (1,3);`);
  const [a, b, c, d] = paths(pic);
  assert.equal(a.tips.length, 1);
  assert.equal(b.tips.length, 2);
  assert.equal(d.tips.length, 0);
  // the tip's point 2pt short of the end, the line stops behind it
  assert.match(c.tips[0].d, new RegExp(`^M${(CM - 2).toFixed(2).replace(/0$/, '')} -${(2 * CM).toFixed(2)}`));
  assert.ok(c.subs[0].segs[0].p[0] < CM - 3);
});

test('paths: -|, |-, controls, circle, ellipse, rectangle, arc, grid, cycle', () => {
  const pic = picture(String.raw`
    \draw (0,0) -| (1,1);
    \draw (0,0) .. controls (0,1) and (1,1) .. (1,0);
    \draw (0,0) circle (1);
    \draw (0,0) ellipse (2 and 1);
    \draw (0,0) rectangle (2,1);
    \draw (1,0) arc (0:90:1);
    \draw[step=0.5] (0,0) grid (1,1);
    \draw (0,0) -- (1,0) -- (1,1) -- cycle;`);
  const ps = paths(pic);
  assert.equal(ps.length, 8);
  nearP(ps[0].subs[0].segs[0].corner, [CM, 0]);
  assert.equal(ps[1].subs[0].segs[0].type, 'C');
  nearP(ps[1].subs[0].segs[0].c2, [CM, CM]);
  assert.equal(ps[2].subs[0].segs.length, 4);
  nearP(ps[2].subs[0].start, [CM, 0]);
  nearP(ps[3].subs[0].start, [2 * CM, 0]);
  assert.ok(ps[4].subs[0].closed);
  nearP(ps[5].subs[0].segs.at(-1).p, [0, CM]);
  assert.equal(ps[6].subs.length, 6);
  assert.ok(ps[7].subs[0].closed && ps[7].subs[0].segs.length === 3);
});

// ---- styles, colours, loops

test('styles: \\tikzset, /.style, /.append style, every node/state/edge, picture options, scopes', () => {
  const styles = [String.raw`mystate/.style={state, fill=blue!20}, every state/.style={very thick}`, String.raw`lbl/.style={font=\small}`];
  const pic = picture(String.raw`
    \node[mystate] (a) {a};
    \begin{scope}[every node/.style={draw=red}]
      \node (b) at (2,0) {b};
    \end{scope}
    \node (c) at (4,0) {c};
    \tikzset{lbl/.append style={text=green}}
    \node[lbl] (d) at (6,0) {d};
    \path (a) edge (b);`, { styles, options: 'every edge/.style={draw, dashed}' });
  const a = pic.nodes.get('a');
  assert.equal(a.shape, 'circle');
  assert.equal(a.st.lw, 1.2);
  assert.equal(a.st.fillColor, 'blue!20');
  assert.equal(pic.nodes.get('b').st.draw, true);
  assert.equal(pic.nodes.get('c').st.draw, false, 'every node in the scope only');
  assert.equal(pic.nodes.get('d').fs, 9);
  assert.equal(pic.nodes.get('d').st.textColor, 'green');
  assert.deepEqual(paths(pic)[0].st.dash, [3, 3]);
  // \tikzstyle (old)
  const old = picture(String.raw`\tikzstyle{big}=[minimum size=2cm, draw] \node[big] (x) {};`);
  near(old.nodes.get('x').w, 2 * CM);
});

test('colours: black is the ink, white the page; the theme\'s colours are classes; mixed with white, translucent', () => {
  assert.deepEqual(paintOf(mixture('black')), { value: 'currentColor', a: 1 });
  assert.deepEqual(paintOf(mixture('white')), { cls: 'paper', a: 1 });
  assert.deepEqual(paintOf(mixture('gray')), { value: 'currentColor', a: 0.5 });
  assert.deepEqual(paintOf(mixture('red')), { cls: 'red', a: 1 });
  assert.deepEqual(paintOf(mixture('blue!20')), { cls: 'blue', a: 0.2 });
  assert.deepEqual(paintOf(mixture('black!30')), { value: 'currentColor', a: 0.3 });
  assert.equal(paintOf(mixture('yellow')).value, '#ffff00');
  assert.equal(paintOf(mixture('red!50!blue')).value, '#800080');
  assert.equal(mixture('nosuch'), null);
  const svg = renderTikz(String.raw`\node[draw=red, fill=blue!20, text=green] {x}; \draw[orange] (0,0) -- (1,1);`).svg;
  assert.match(svg, /class="ltx-tk-f-paper"/);
  assert.match(svg, /class="ltx-tk-f-blue ltx-tk-s-red" fill-opacity="0.2"/);
  assert.match(svg, /<text [^>]*class="ltx-tk-f-green"/);
  assert.match(svg, /class="ltx-tk-s-orange"/);
  // \definecolor's, given by latex.js
  assert.equal(tikz.defineColour('HTML', 'FF8800'), 'ff8800');
  assert.equal(tikz.defineColour('RGB', '0,128,255'), '0080ff');
  assert.equal(tikz.defineColour('rgb', '1,0,0'), 'ff0000');
  assert.match(renderTikz(String.raw`\draw[mine] (0,0) -- (1,1);`, { colours: { mine: { hex: '123456' } } }).svg, /stroke="#123456"/);
});

test('\\foreach: lists, ranges with steps, letters, several variables, count, nested; capped', () => {
  assert.deepEqual(expandList('1,...,5', 100), ['1', '2', '3', '4', '5']);
  assert.deepEqual(expandList('0,2,...,8', 100), ['0', '2', '4', '6', '8']);
  assert.deepEqual(expandList('a,...,d', 100), ['a', 'b', 'c', 'd']);
  assert.deepEqual(expandList('5,...,1', 100), ['5', '4', '3', '2', '1']);
  assert.equal(expandList('1,...,100000', 1000).length, 1000);
  const pic = picture(String.raw`
    \foreach \i in {0,...,3} \node[state] (q\i) at (2*\i,0) {$q_\i$};
    \foreach \a/\b/\l in {0/1/a, 1/2/b, 2/3/c} { \draw[->] (q\a) -- node {\l} (q\b); }
    \foreach \x in {0,1} \foreach \y in {0,1} \fill (\x,\y+3) circle (2pt);
    \foreach \x [count=\n] in {a,b} \node at (\n,6) {\x};`);
  assert.equal([...pic.nodes.keys()].filter((k) => /^q\d$/.test(k)).length, 4);
  near(pic.nodes.get('q3').x, 6 * CM);
  assert.equal(paths(pic).length, 3 + 4);
  assert.deepEqual(texts(pic).map(textOf).slice(4), ['a', 'b', 'c', 'a', 'b']);
  assert.equal(pic.unsupported, 0);
});

test('node text: maths with sub- and superscripts, Greek, symbols; formats; line breaks', () => {
  const t = readText(String.raw`$q_{12}^\prime$`);
  assert.deepEqual(t.lines[0].runs.map((r) => [r.t, r.it, r.size < 1, r.shift > 0]), [['q', true, false, false], ['12', false, true, true], ['′', false, true, false]]);
  assert.equal(readText(String.raw`$\Sigma\setminus\{a\}$`).lines[0].runs.map((r) => r.t).join(''), 'Σ ∖ {a}');
  assert.equal(readText(String.raw`$\varepsilon, \alpha \to \beta$`).lines[0].runs.map((r) => r.t).join(''), 'ε, α → β');
  assert.equal(readText(String.raw`\textbf{a}~b -- c`).lines[0].runs.map((r) => `${r.bf ? '*' : ''}${r.t}`).join('|'), '*a| b – c');
  assert.equal(readText(String.raw`one\\two \\ three`).lines.length, 3);
  assert.equal(readText(String.raw`\unknown{x}y`).lines[0].runs.map((r) => r.t).join(''), 'xy');
  assert.equal(readText(String.raw`$\mathbb{N}$`).lines[0].runs[0].t, 'ℕ');
  const svg = renderTikz(String.raw`\node[align=center] {a\\b};`).svg;
  assert.equal(count(svg, 'tspan'), 2);
});

// ---- whole pictures

const DFA = String.raw`
  \node[state, initial] (q0) {$q_0$};
  \node[state] (q1) [right=of q0] {$q_1$};
  \node[state, accepting] (q2) [right=of q1] {$q_2$};
  \path[->] (q0) edge node {0} (q1)
            (q1) edge node {1} (q2)
            (q2) edge [loop above] node {0,1} ();`;

test('a classic DFA: three states (one accepting: two circles), three edges and the initial arrow, five labels', () => {
  const r = renderTikz(DFA, { options: '->, >=stealth, shorten >=1pt, auto, node distance=2cm, semithick' });
  assert.ok(r && !r.partial);
  assert.equal(count(r.svg, 'circle'), 4);
  assert.equal(count(r.svg, 'text'), 3 + 3 + 1);
  // four lines, four tips
  assert.equal((r.svg.match(/<path d="[^"]*" fill="none" stroke="currentColor"/g) ?? []).length, 4);
  assert.equal((r.svg.match(/<path d="[^"]*" fill="currentColor" stroke="none"/g) ?? []).length, 4);
  assert.match(r.svg, /^<svg class="ltx-tikz" viewbox="[-\d. ]+" width="[\d.]+em" height="[\d.]+em" role="img" aria-label="TikZ picture">/);
  assert.match(r.svg, /<\/svg>$/);
});

test('an NFA with loops and bends: every edge drawn, labels beside them', () => {
  const nfa = String.raw`
    \begin{tikzpicture}[shorten >=1pt,node distance=2.5cm,on grid,auto]
    \node[state,initial] (q_0) {$q_0$};
    \node[state] (q_1) [above right=of q_0] {$q_1$};
    \node[state] (q_2) [below right=of q_0] {$q_2$};
    \node[state,accepting](q_3) [below right=of q_1] {$q_3$};
    \path[->] (q_0) edge node {0} (q_1)
                    edge node [swap] {1} (q_2)
              (q_1) edge node {1} (q_3)
                    edge [loop above] node {0} ()
              (q_2) edge node [swap] {0} (q_3)
                    edge [loop below] node {1} ()
              (q_3) edge [bend left] node {$\varepsilon$} (q_0);
    \end{tikzpicture}`;
  const html = renderLatex(nfa, { tikz });
  assert.match(html, /<div class="ltx-tikzpic" data-line="1"><svg class="ltx-tikz"/);
  const svg = html.match(/<svg[\s\S]*<\/svg>/)[0];
  assert.equal(count(svg, 'circle'), 5);
  assert.equal(count(svg, 'text'), 4 + 7 + 1);
  // eight lines, eight tips (TikZ's default, `to`: two strokes)
  assert.equal((svg.match(/<path d="[^"]*" fill="none" stroke="currentColor" stroke-width="[\d.]+"\/>/g) ?? []).length, 8);
  assert.equal((svg.match(/<path d="[^"]*" fill="none" stroke="currentColor" stroke-width="[\d.]+" stroke-linecap="round"/g) ?? []).length, 8);
  assert.doesNotMatch(html, /not drawn here/);
});

test('in a document: figures keep their numbers; \\input .tikz files, \\resizebox and \\scalebox, \\tikz inline, \\tikzset in the preamble', () => {
  const files = { 'figs/aut.tikz.tex': null, 'figs/aut.tikz': String.raw`\begin{tikzpicture}\node[st] (a) {a};\end{tikzpicture}` };
  const doc = String.raw`\documentclass{article}
\usepackage{tikz}
\tikzset{st/.style={state, fill=red!10}}
\definecolor{mine}{HTML}{336699}
\begin{document}
\begin{figure}\centering\input{figs/aut.tikz}\caption{One.}\end{figure}
\begin{figure}\resizebox{0.5\textwidth}{!}{\input{figs/aut.tikz}}\caption{Two.}\end{figure}
\begin{figure}\scalebox{2}{\begin{tikzpicture}\draw[mine] (0,0) -- (1,0);\end{tikzpicture}}\caption{Three.}\end{figure}
A line \tikz \draw (0,0) circle (1ex); here.
\end{document}`;
  const html = renderLatex(doc, { tikz, files, path: 'main.tex' });
  assert.deepEqual([...html.matchAll(/class="ltx-caplabel">([^<]*)</g)].map((m) => m[1]), ['Figure 1:', 'Figure 2:', 'Figure 3:']);
  assert.equal(count(html, 'svg'), 4);
  assert.match(html, /<svg class="ltx-tikz[^"]*"[^>]* data-jb-width="50%"/);
  assert.match(html, /class="ltx-tk-f-red ltx-tk-s-red"|class="ltx-tk-f-red"/);
  assert.match(html, /stroke="#336699"/);
  assert.match(html, /A line <svg class="ltx-tikz ltx-tikz-inline"/);
  // its width doubled by \scalebox
  const three = [...html.matchAll(/<svg [^>]*width="([\d.]+)em"/g)].map((m) => parseFloat(m[1]));
  const plain = renderTikz(String.raw`\draw (0,0) -- (1,0);`).svg.match(/width="([\d.]+)em"/)[1];
  near(three[2], 2 * parseFloat(plain), 0.02);
  // without tikz.js: the placeholder, as before
  assert.match(renderLatex(doc, { files, path: 'main.tex' }), /TikZ picture \(not drawn here\)/);
});

// ---- what is not read

test('what is mostly not read keeps the placeholder; partly, is drawn and says so', () => {
  assert.equal(renderTikz(String.raw`\matrix (m) [matrix of nodes] { a & b \\ }; \draw (m-1-1) -- (m-1-2);`), null);
  assert.equal(renderTikz(String.raw`\draw plot[smooth] coordinates {(0,0) (1,1)};`), null);
  assert.equal(renderTikz(''), null);
  const r = renderTikz(String.raw`\node[state] (a) {}; \node[state] (b) at (2,0) {}; \draw (a) -- (b); \pic {cube};`);
  assert.ok(r.partial);
  assert.match(r.svg, /aria-label="TikZ picture \(partly drawn: 1 part not read here\)"/);
  assert.match(renderLatex(String.raw`\begin{tikzpicture}\matrix {a\\};\end{tikzpicture}`, { tikz }), /TikZ picture \(not drawn here\)/);
  assert.match(renderLatex(String.raw`\begin{tikzpicture}\draw (0,0)--(1,0); \pic{x};\end{tikzpicture}`, { tikz }), /title="Parts of this TikZ picture are not drawn here"/);
});

test('malformed pictures degrade without throwing: unclosed brackets, unknown options, missing semicolons, unknown nodes', () => {
  const bad = [
    String.raw`\draw (0,0 -- (1,1);`,
    String.raw`\draw [red (0,0) -- (1,1);`,
    String.raw`\node {unclosed; \draw (0,0) -- (1,1);`,
    String.raw`\draw[frobnicate=3, colour=nosuch] (0,0) -- (1,1)`,
    String.raw`\draw (0,0) -- (1,1) \draw (1,1) -- (2,0);`,
    String.raw`\draw (nowhere) -- (1,1); \draw (0,0) -- (1,1);`,
    String.raw`\foreach \x in {1,...,} \draw (\x,0) -- (0,0);`,
    String.raw`\foreach \x in \draw;`,
    String.raw`\begin{scope}[ \draw (0,0) -- (1,1);`,
    String.raw`\node[state] (a) {}; \path (a) edge[loop] ();`,
    String.raw`\draw ($(0,0)!0.5!$) -- (1,1); \draw (0,0) -- (1,1);`,
    String.raw`\draw (0,0) arc (0:90:) -- (1,1);`,
    String.raw`}}}{{{ ;;; \draw (0,0) -- (1,1);`,
    '\\draw (0,0) -- (1,1); \\',
  ];
  for (const b of bad) {
    assert.doesNotThrow(() => renderTikz(b), b);
    assert.doesNotThrow(() => renderLatex(`\\begin{tikzpicture}${b}\\end{tikzpicture}`, { tikz }), b);
  }
  // what can be drawn is
  assert.ok(renderTikz(String.raw`\draw (0,0) -- (1,1) \draw (1,1) -- (2,0);`));
  assert.ok(renderTikz(String.raw`\draw (nowhere) -- (1,1); \draw (0,0) -- (1,1); \draw (0,1) -- (1,1);`));
});

test('linear on adversarial input, and a big picture is capped', () => {
  const t0 = performance.now();
  for (const s of ['('.repeat(50000), '{'.repeat(50000), '\\draw '.repeat(20000), '\\draw (0,0)'.repeat(10000), '[' + 'a,'.repeat(50000),
    '\\node {$' + '_{'.repeat(5000) + '$};', '\\draw ' + '-- (1,1) '.repeat(20000) + ';', '$'.repeat(50000), '\\foreach \\x in {1,...,1000} \\foreach \\y in {1,...,1000} {}']) {
    renderTikz(s);
  }
  const big = String.raw`\foreach \x in {1,...,1000} \foreach \y in {1,...,1000} \draw (\x,\y) -- +(1,0);`;
  const t1 = performance.now();
  const r = renderTikz(big);
  assert.ok(performance.now() - t1 < 3000, `the big picture took ${performance.now() - t1} ms`);
  assert.ok(r.partial);
  assert.ok(count(r.svg, 'path') <= _test.MAX_ITEMS);
  assert.ok(performance.now() - t0 < 8000, `took ${performance.now() - t0} ms`);
});

test('nothing of the document reaches the SVG as markup: texts escaped, colours, styles and names never written', () => {
  const evil = String.raw`
    \node[draw, red" onload="alert(1)] (x" onclick="y) at (0,0) {<img src=x onerror=alert(1)>};
    \node[fill=blue" onmouseover="z, text=red;background:url(javascript:x)] at (1,0) {\href{javascript:alert(1)}{x}};
    \tikzset{a"b/.style={draw}} \node[a"b] at (2,0) {"><script>alert(1)</script>};
    \draw[dash pattern=on 1pt" onclick="x off 2pt] (0,0) -- (1,1);`;
  const r = renderTikz(evil);
  assert.ok(r);
  // (the markup: tags and attributes, the texts between them out)
  const markup = r.svg.replace(/>[^<]*</g, '><');
  assert.doesNotMatch(markup, /<(?:img|script)|onerror|onload|onclick|onmouseover|javascript:|href|style=/i);
  assert.doesNotMatch(r.svg, /<(?:img|script)/i);
  assert.match(r.svg, /&lt;img src=x onerror=alert\(1\)&gt;/);
  for (const [, v] of r.svg.matchAll(/="([^"]*)"/g)) assert.match(v, /^[\w .,#%()\-:]*$/, v);
});
