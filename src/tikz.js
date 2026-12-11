// A TikZ picture as SVG, for the LaTeX preview (latex.js): a subset of TikZ aimed at automata
// and simple diagrams. Pure (no DOM), like latex.js; loaded only when a document has a picture
// (renderjob.js loadTikz), and by the render worker at once.
//
// What it reads (see the README's LaTeX section for the list):
//   - statements: \draw, \path, \fill, \filldraw, \node, \coordinate, \foreach (nested, capped),
//     \begin{scope}[…], { … }, \tikzset, \tikzstyle, \pgfmathsetmacro, \def;
//   - coordinates: (x,y) in cm by default or with units, polar (a:r), named nodes and their
//     anchors (q0.north, q0.30), +(…) and ++(…), (a |- b), calc's ($(a)!0.5!(b)$) and sums;
//   - path operations: --, -|, |-, .. controls .., to and edge (bend left/right, in/out,
//     looseness, loop above/below/left/right), circle, ellipse, rectangle, arc, grid, cycle,
//     node and coordinate on a path (pos, midway, auto, swap, above …, sloped);
//   - nodes: rectangle, circle, ellipse; draw, fill, text, inner sep, minimum size/width/height,
//     font sizes, align with \\, rounded corners; the automata library's state, initial
//     (initial text, initial where), accepting (by double, by arrow); the positioning library's
//     right=of q0, above right=2cm of q0, on grid, and the old right of=q0; label=…;
//   - styles: name/.style, .append style, every node/state/edge/loop/label, picture options
//     (->, >=stealth, node distance, auto, scale, x, y, shift, rotate …).
// What it does not read (\matrix, pics, plots, let, decorations, shadings, clipping …) is left
// out, counted; a picture that is mostly that is not drawn at all (renderTikz returns null),
// and latex.js shows its placeholder as before.
//
// Text in nodes is SVG <text>, not MathML: a node's size must be known here, without a DOM,
// to place arrows on its border, and text whose width is estimated from its characters is
// centred where it belongs whatever the font; MathML in a <foreignObject> would need a box
// of known size, and be sized and sanitised apart. So $q_0$ is an italic q and a smaller 0 a
// little lower (a <tspan> with dy, which every browser places), \Sigma a Σ (texmath.js's
// symbols), \textbf bold; what is not known shows its argument's text.
//
// Everything written is built here: numbers formatted from numbers, colours from a fixed list
// (the document's names choose among them, never reach the SVG), text escaped. Black is
// currentColor and white the page's own background, and the five colours of the page's theme
// (red, blue, green, orange, violet) are classes (latex.css), so that a picture reads in both
// themes; a colour mixed with white is that colour, translucent.
//
// Linear in the picture's text: every statement is read once (a \foreach's body once per
// round, and all its rounds are capped, MAX_WORK); a bracket never closed ends what it is in.

import { escapeHtml } from './markdown.js';
import { mathSymbol } from './texmath.js';
import { TEXT_SYMBOLS, TEXT_ACCENTS } from './latexwords.js';

const CM = 28.452756; // pt
const DEG = Math.PI / 180;
const UNITS = { pt: 1, cm: CM, mm: CM / 10, in: 72.27, bp: 72.27 / 72, px: 72.27 / 72, pc: 12, dd: 1.07, cc: 12.84, sp: 1 / 65536 };
const MAX_SOURCE = 200000; // characters of a picture read
const MAX_WORK = 1000000; // characters of statements read in all (a \foreach's body again each round)
const MAX_ITEMS = 2500; // shapes, paths and texts drawn
const MAX_ROUNDS = 1000; // rounds of one \foreach
const MAX_ALL_ROUNDS = 20000; // and of all
const MAX_NEST = 24; // scopes, loops, styles in styles, groups in text
const MAX_GRID = 200; // lines of a grid, each way
const FS = 10; // the document's font size (pt): 1em of the page

// ---------------------------------------------------------------- reading the text

const PAIR = { '(': ')', '[': ']', '{': '}' };

/** The index of the bracket closing the one at s[i] ( ( [ or { ), -1 if none before `end`. Braces nest inside the others. */
function closing(s, i, end = s.length) {
  const open = s[i];
  const close = PAIR[open];
  let n = 0;
  let b = 0;
  for (let k = i; k < end; k++) {
    const c = s[k];
    if (c === '\\') { k++; continue; }
    if (c === '{') {
      if (open === '{') n++;
      else b++;
      continue;
    }
    if (c === '}') {
      if (open === '{') { if (--n === 0) return k; } else if (--b < 0) return -1;
      continue;
    }
    if (b > 0) continue;
    if (c === open) n++;
    else if (c === close && --n === 0) return k;
  }
  return -1;
}

/** `s` cut at `sep` where no bracket is open. */
function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0;
  let last = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') { k++; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (c === sep && depth === 0) {
      out.push(s.slice(last, k));
      last = k + 1;
    }
  }
  out.push(s.slice(last));
  return out;
}

/** Where `s` has `sep` with no bracket open, from `from` on; -1 if nowhere. */
function findTop(s, sep, from = 0) {
  let depth = 0;
  for (let k = from; k < s.length; k++) {
    const c = s[k];
    if (c === '\\') { k++; continue; }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && s.startsWith(sep, k)) return k;
  }
  return -1;
}

/** One pair of braces around all of `s` taken off. */
function unbrace(s) {
  const t = s.trim();
  return t[0] === '{' && closing(t, 0) === t.length - 1 ? t.slice(1, -1).trim() : t;
}

// ---------------------------------------------------------------- numbers

const fmt = (v) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) || !Number.isFinite(r) ? '0' : String(r);
};

const FUNCS = {
  sin: (x) => Math.sin(x * DEG), cos: (x) => Math.cos(x * DEG), tan: (x) => Math.tan(x * DEG), sqrt: Math.sqrt, abs: Math.abs,
  exp: Math.exp, ln: Math.log, log10: Math.log10, round: Math.round, floor: Math.floor, ceil: Math.ceil, int: Math.trunc,
  min: Math.min, max: Math.max, mod: (a, b) => a % b, atan: (x) => Math.atan(x) / DEG, atan2: (y, x) => Math.atan2(y, x) / DEG,
  asin: (x) => Math.asin(x) / DEG, acos: (x) => Math.acos(x) / DEG, rad: (x) => x * DEG, deg: (x) => x / DEG, veclen: Math.hypot,
  pow: Math.pow,
};
const NUMBER = /\d*\.\d+|\d+\.?/y;
const UNIT = /\s*(pt|cm|mm|in|bp|px|pc|dd|cc|sp|em|ex)(?![A-Za-z])/y;
const NAME = /[A-Za-z]+/y;

/**
 * An expression of pgfmath's (numbers with units, + - * / ^, parentheses, sin, cos, sqrt …):
 * {v, unit} (v in pt when a unit was given), or null if it is not one.
 */
function evalExpr(src, fs = FS) {
  const s = String(src);
  let i = 0;
  let unit = false;
  let depth = 0;
  const ws = () => { while (i < s.length && (s[i] === ' ' || s[i] === '\t' || s[i] === '\n')) i++; };
  const fail = () => { throw new Error('not an expression'); };
  function primary() {
    ws();
    if (++depth > MAX_NEST) fail();
    try {
      const c = s[i];
      let v;
      if (c === '(' || c === '{') {
        i++;
        v = sum();
        ws();
        if (s[i] !== (c === '(' ? ')' : '}')) fail();
        i++;
      } else if (c === '-') { i++; return -power(); } else if (c === '+') { i++; return power(); } else {
        NUMBER.lastIndex = i;
        const m = NUMBER.exec(s);
        if (m) {
          v = parseFloat(m[0]);
          i = NUMBER.lastIndex;
        } else if (s.startsWith('\\pgflinewidth', i)) {
          i += 13;
          unit = true;
          return 0.4;
        } else {
          NAME.lastIndex = i;
          const w = NAME.exec(s);
          if (!w) fail();
          i = NAME.lastIndex;
          const name = w[0];
          if (name === 'pi') v = Math.PI;
          else if (name === 'e') v = Math.E;
          else if (name === 'true') v = 1;
          else if (name === 'false') v = 0;
          else if (Object.hasOwn(FUNCS, name)) {
            ws();
            if (s[i] !== '(') fail();
            i++;
            const args = [sum()];
            ws();
            while (s[i] === ',') { i++; args.push(sum()); ws(); }
            if (s[i] !== ')') fail();
            i++;
            v = FUNCS[name](...args);
          } else fail();
        }
      }
      UNIT.lastIndex = i;
      const u = UNIT.exec(s);
      if (u) {
        i = UNIT.lastIndex;
        unit = true;
        v *= u[1] === 'em' ? fs : u[1] === 'ex' ? 0.43 * fs : UNITS[u[1]];
      } else if (/^\s*r(?![A-Za-z])/.test(s.slice(i, i + 4))) {
        // (pgfmath's `r`: radians)
        i = s.indexOf('r', i) + 1;
        v /= DEG;
      }
      return v;
    } finally {
      depth--;
    }
  }
  function power() {
    let v = primary();
    ws();
    while (s[i] === '^') { i++; v **= primary(); ws(); }
    return v;
  }
  function term() {
    let v = power();
    for (;;) {
      ws();
      if (s[i] === '*') { i++; v *= power(); } else if (s[i] === '/') { i++; v /= power(); } else return v;
    }
  }
  function sum() {
    let v = term();
    for (;;) {
      ws();
      if (s[i] === '+') { i++; v += term(); } else if (s[i] === '-') { i++; v -= term(); } else return v;
    }
  }
  try {
    const v = sum();
    ws();
    if (i < s.length || !Number.isFinite(v)) return null;
    return { v, unit };
  } catch {
    return null;
  }
}

/** A length (pt; a number alone is pt), or null. */
function dim(v, fs = FS) {
  const r = evalExpr(v, fs);
  return r ? r.v : null;
}

/** A number (an angle, a factor), or null. */
function num(v) {
  const r = evalExpr(v);
  return r && !r.unit ? r.v : r ? r.v : null;
}

// ---------------------------------------------------------------- geometry

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const len = (a) => Math.hypot(a[0], a[1]);
const dir = (deg) => [Math.cos(deg * DEG), Math.sin(deg * DEG)];
const angleOf = (v) => Math.atan2(v[1], v[0]) / DEG;
const unit = (v) => {
  const l = len(v);
  return l > 1e-9 ? [v[0] / l, v[1] / l] : [1, 0];
};
const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;

const IDENTITY = [1, 0, 0, 1, 0, 0];
/** Transformation `m` after `n` (as TikZ adds one: the new one applies to the coordinates first). */
const compose = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
const linear = (m, p) => [m[0] * p[0] + m[2] * p[1], m[1] * p[0] + m[3] * p[1]];

/** A cubic Bézier's point at t. */
function bezier(p0, c1, c2, p1, t) {
  const u = 1 - t;
  return [u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p1[0],
    u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p1[1]];
}
/** Its direction at t. */
function bezierDir(p0, c1, c2, p1, t) {
  const u = 1 - t;
  const d = [3 * u * u * (c1[0] - p0[0]) + 6 * u * t * (c2[0] - c1[0]) + 3 * t * t * (p1[0] - c2[0]),
    3 * u * u * (c1[1] - p0[1]) + 6 * u * t * (c2[1] - c1[1]) + 3 * t * t * (p1[1] - c2[1])];
  return len(d) > 1e-9 ? d : sub(p1, p0);
}

/** The pieces of an elliptic arc (centre c, axes ax, ay) from angle a to b, as Béziers: [c1, c2, end][]. */
function arcPieces(c, ax, ay, a, b) {
  const out = [];
  const n = Math.max(1, Math.min(16, Math.ceil(Math.abs(b - a) / 90)));
  const step = (b - a) / n;
  const P = (t) => add(c, add(mul(ax, Math.cos(t * DEG)), mul(ay, Math.sin(t * DEG))));
  const D = (t) => add(mul(ax, -Math.sin(t * DEG)), mul(ay, Math.cos(t * DEG)));
  const h = (4 / 3) * Math.tan((step * DEG) / 4);
  for (let k = 0; k < n; k++) {
    const t0 = a + k * step;
    const t1 = t0 + step;
    out.push([add(P(t0), mul(D(t0), h)), sub(P(t1), mul(D(t1), h)), P(t1)]);
  }
  return out;
}

// A segment of a path: {type: 'L'|'C', from, p, c1?, c2?}; and for a node on it, a point and a
// direction at t (a -| or |- is two lines, its corner at 0.5).
function segAt(seg, t) {
  if (seg.type === 'C') return bezier(seg.from, seg.c1, seg.c2, seg.p, t);
  if (seg.corner) return t < 0.5 ? add(seg.from, mul(sub(seg.corner, seg.from), 2 * t)) : add(seg.corner, mul(sub(seg.p, seg.corner), 2 * t - 1));
  return add(seg.from, mul(sub(seg.p, seg.from), t));
}
function segDir(seg, t) {
  if (seg.type === 'C') return bezierDir(seg.from, seg.c1, seg.c2, seg.p, t);
  if (seg.corner) return t < 0.5 ? sub(seg.corner, seg.from) : sub(seg.p, seg.corner);
  return sub(seg.p, seg.from);
}

// ---------------------------------------------------------------- colours

// xcolor's colours: their red, green, blue; those of the page's theme have a class (latex.css)
const RGB = {
  black: [0, 0, 0], white: [1, 1, 1], red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], cyan: [0, 1, 1], magenta: [1, 0, 1],
  yellow: [1, 1, 0], orange: [1, 0.5, 0], violet: [0.5, 0, 0.5], purple: [0.75, 0, 0.25], brown: [0.75, 0.5, 0.25], teal: [0, 0.5, 0.5],
  olive: [0.5, 0.5, 0], lime: [0.75, 1, 0], pink: [1, 0.75, 0.75], gray: [0.5, 0.5, 0.5], grey: [0.5, 0.5, 0.5], darkgray: [0.25, 0.25, 0.25],
  lightgray: [0.75, 0.75, 0.75], darkgrey: [0.25, 0.25, 0.25], lightgrey: [0.75, 0.75, 0.75],
};
const THEMED = { red: 'red', blue: 'blue', green: 'green', orange: 'orange', violet: 'violet', purple: 'violet', magenta: 'violet' };
const GREYS = { gray: 0.5, grey: 0.5, darkgray: 0.75, darkgrey: 0.75, lightgray: 0.25, lightgrey: 0.25 };

/**
 * A colour as xcolor reads it (red, blue!30, red!50!black, a \definecolor'd name) as a mixture:
 * {ink, paper, hues: {name: weight}, rgb: {hex: weight}}; null if it names none.
 */
function mixture(spec, pic, depth = 0) {
  const parts = String(spec).trim().split('!').map((x) => x.trim());
  if (!parts[0] || depth > 4) return null;
  let m = base(parts[0], pic, depth);
  if (!m) return null;
  for (let k = 1; k < parts.length; k += 2) {
    const p = parseFloat(parts[k]);
    if (!Number.isFinite(p)) return null;
    const other = k + 1 < parts.length ? base(parts[k + 1], pic, depth) : base('white', pic, depth);
    if (!other) return null;
    m = blend(m, other, Math.max(0, Math.min(100, p)) / 100);
  }
  return m;
}
function base(name, pic, depth) {
  if (name === '.') return pic?.lastColour ?? { ink: 1 };
  if (Object.hasOwn(GREYS, name)) return { ink: GREYS[name], paper: 1 - GREYS[name] };
  if (name === 'black') return { ink: 1 };
  if (name === 'white') return { paper: 1 };
  if (Object.hasOwn(RGB, name)) return { [`hue:${name}`]: 1 };
  const own = pic?.colours?.get(name);
  if (own) {
    if (own.hex) return { [`hex:${own.hex}`]: 1 };
    if (own.spec) return mixture(own.spec, pic, depth + 1);
  }
  return null;
}
function blend(a, b, p) {
  const out = {};
  for (const [k, v] of Object.entries(a)) out[k] = (out[k] ?? 0) + v * p;
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v * (1 - p);
  return out;
}

/** A mixture as what is drawn: {cls} (a class of latex.css's) or {value}, and its opacity. */
function paintOf(m) {
  if (!m) return null;
  const paper = m.paper ?? 0;
  const ink = m.ink ?? 0;
  const hues = Object.entries(m).filter(([k, v]) => k !== 'ink' && k !== 'paper' && v > 1e-6);
  const a = Math.max(0, Math.min(1, 1 - paper));
  if (a < 0.02) return { cls: 'paper', a: 1 };
  if (!hues.length) return { value: 'currentColor', a: round3(ink / (ink + paper || 1)) };
  if (hues.length === 1 && hues[0][0].startsWith('hue:') && Object.hasOwn(THEMED, hues[0][0].slice(4))) {
    return { cls: THEMED[hues[0][0].slice(4)], a: round3(a) };
  }
  // several (or not the theme's): the colour they make, mixed (black as black)
  let rgb = [0, 0, 0];
  let w = 0;
  for (const [k, v] of hues) {
    const c = k.startsWith('hue:') ? RGB[k.slice(4)] : hexRgb(k.slice(4));
    rgb = add3(rgb, c.map((x) => x * v));
    w += v;
  }
  w += ink;
  const c = rgb.map((x) => x / (w || 1));
  return { value: `#${c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}`, a: round3(a) };
}
const round3 = (x) => Math.round(x * 1000) / 1000;
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const hexRgb = (h) => [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16) / 255);

/** \definecolor's model and values as a hex colour (6 digits), or null. */
export function defineColour(model, values) {
  const v = String(values).split(',').map((x) => parseFloat(x));
  const m = String(model).trim();
  let rgb = null;
  if (m === 'HTML' && /^\s*[0-9A-Fa-f]{6}\s*$/.test(values)) return String(values).trim().toLowerCase();
  if (m === 'RGB' && v.length === 3) rgb = v.map((x) => x / 255);
  else if (m === 'rgb' && v.length === 3) rgb = v;
  else if (m === 'gray' && v.length === 1) rgb = [v[0], v[0], v[0]];
  else if (m === 'cmyk' && v.length === 4) rgb = v.slice(0, 3).map((x) => (1 - x) * (1 - v[3]));
  else if (m === 'cmy' && v.length === 3) rgb = v.map((x) => 1 - x);
  if (!rgb || !rgb.every((x) => Number.isFinite(x))) return null;
  return rgb.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- arrow tips

const TIPS = {
  '>': 'default', '<': 'default', '>>': 'default', '<<': 'default', to: 'to', To: 'to', stealth: 'stealth', Stealth: 'stealth',
  latex: 'latex', Latex: 'latex', 'triangle 45': 'triangle', 'triangle 60': 'triangle', 'triangle 90': 'triangle', Triangle: 'triangle',
  'open triangle 45': 'triangle', 'angle 45': 'to', 'angle 60': 'to', 'angle 90': 'to', 'Straight Barb': 'to', 'Classical TikZ Rightarrow': 'to',
  'Computer Modern Rightarrow': 'to', Rightarrow: 'to', Kite: 'stealth', 'Arc Barb': 'to', 'Hooks': 'to', '|': 'bar', Bar: 'bar',
  'serif cm': 'bar', o: 'circle', '*': 'dot', Circle: 'dot', Square: 'triangle', Rectangle: 'triangle', Diamond: 'triangle',
  diamond: 'triangle', implies: 'to', Implies: 'to', space: null, 'round cap': null, 'butt cap': null, '': null,
};

/** An arrow tip's name (stealth, {Stealth[length=2mm]}, latex') as one of the kinds drawn; undefined if none. */
function tipKind(name) {
  let t = name.trim();
  if (t.startsWith('{') && t.endsWith('}')) t = t.slice(1, -1).trim();
  t = t.replace(/\[[^\]]*\]/g, '').replace(/'+$/, '').trim();
  if (Object.hasOwn(TIPS, t)) return TIPS[t];
  // (two of them: the first decides)
  const two = /^(\w[\w ]*?)\s*(?:\1|\.|>|<)$/.exec(t);
  return two && Object.hasOwn(TIPS, two[1]) ? TIPS[two[1]] : undefined;
}

/** An arrow specification (->, <->, -{Stealth}, latex-latex, |-|): [start, end] kinds, or null. */
function arrowSpec(k) {
  for (let p = k.indexOf('-'); p >= 0; p = k.indexOf('-', p + 1)) {
    const a = tipKind(k.slice(0, p));
    const b = tipKind(k.slice(p + 1));
    if (a !== undefined && b !== undefined) return [a, b];
  }
  return null;
}

/** How far a tip reaches back from its point, along the line (the line stops there). */
function tipBack(kind, lw) {
  const L = 3 + 4.5 * lw;
  switch (kind) {
    case 'stealth': return 0.55 * L;
    case 'latex': return 0.85 * L;
    case 'triangle': return 0.9 * L;
    case 'circle': case 'dot': return 2 * (1.5 + lw);
    case 'to': return lw * 0.6;
    default: return 0;
  }
}

/** A tip at `p`, pointing along `u`: {d, filled}. */
function tipShape(kind, p, u, lw) {
  const n = [-u[1], u[0]];
  const L = 3 + 4.5 * lw;
  const at = (back, side) => add(p, add(mul(u, -back), mul(n, side)));
  const P = (q) => `${fmt(q[0])} ${fmt(-q[1])}`;
  switch (kind) {
    case 'stealth': {
      const W = 0.62 * L;
      return { d: `M${P(p)}L${P(at(L, W / 2))}L${P(at(0.6 * L, 0))}L${P(at(L, -W / 2))}Z`, filled: true };
    }
    case 'latex': {
      const W = 0.75 * L;
      return { d: `M${P(p)}Q${P(at(0.45 * L, 0.2 * W))} ${P(at(L, W / 2))}L${P(at(L, -W / 2))}Q${P(at(0.45 * L, -0.2 * W))} ${P(p)}Z`, filled: true };
    }
    case 'triangle': {
      const W = 0.85 * L;
      return { d: `M${P(p)}L${P(at(L, W / 2))}L${P(at(L, -W / 2))}Z`, filled: true };
    }
    case 'bar': {
      const W = 2 + 1.5 * lw;
      return { d: `M${P(at(0, W))}L${P(at(0, -W))}`, filled: false };
    }
    case 'circle': case 'dot': {
      const r = 1.5 + lw;
      const c = at(r, 0);
      return { d: `M${P(add(c, [r, 0]))}A${fmt(r)} ${fmt(r)} 0 1 0 ${P(sub(c, [r, 0]))}A${fmt(r)} ${fmt(r)} 0 1 0 ${P(add(c, [r, 0]))}Z`, filled: kind === 'dot' };
    }
    default: {
      // TikZ's `to`: two barbs curving back from the point
      const B = 1.6 + 2.4 * lw;
      const W = 1.25 * B;
      return { d: `M${P(at(B, W))}Q${P(at(0.35 * B, 0.2 * W))} ${P(p)}Q${P(at(0.35 * B, -0.2 * W))} ${P(at(B, -W))}`, filled: false };
    }
  }
}

// ---------------------------------------------------------------- text in nodes

const FONT_SIZES = { tiny: 5, scriptsize: 7, footnotesize: 8, small: 9, normalsize: 10, large: 12, Large: 14.4, LARGE: 17.28, huge: 20.74, Huge: 24.88 };
const MATH_FUNCS = new Set('sin cos tan cot sec csc log ln lg exp min max lim sup inf det dim deg gcd lcm mod arg ker hom Pr'.split(' '));
const MATH_ACCENT = { bar: '̄', overline: '̅', hat: '̂', widehat: '̂', tilde: '̃', widetilde: '̃', vec: '⃗',
  dot: '̇', ddot: '̈', check: '̌', breve: '̆', acute: '́', grave: '̀', underline: '̲', mathring: '̊' };
const BB = { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' };
const CAL = { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ' };
const SPACES = { ',': ' ', ':': ' ', ';': ' ', ' ': ' ', quad: ' ', qquad: '  ', enspace: ' ', thinspace: ' ', '!': '' };
const MATH_SPACED = new Set('=<>+−×±∓≤≥≠≈≡∼≃≅∈∉∋⊂⊃⊆⊇⊊∪∩∧∨→←↔⇒⇐⇔↦⊢⊨∣∖⋅∘'.split(''));

/** The width of a character in em (a rough serif's). */
function charWidth(ch) {
  if (ch === ' ' || ch === ' ') return 0.33;
  if (/[̀-ͯ⃗]/.test(ch)) return 0;
  if (/[   ]/.test(ch)) return 0.2;
  if (ch === ' ') return 1;
  if (ch === ' ') return 0.5;
  if ('ilj.,;:!|\'`ı'.includes(ch)) return 0.28;
  if ('frt()[]{}/-'.includes(ch)) return 0.36;
  if ('mw'.includes(ch)) return 0.78;
  if ('MW'.includes(ch)) return 0.95;
  if (/[A-Z]/.test(ch)) return 0.7;
  if (/[0-9a-z]/.test(ch)) return 0.5;
  if (MATH_SPACED.has(ch)) return 0.78;
  return 0.6;
}

/**
 * A node's text (LaTeX, maths in $…$) as lines of runs: {lines: [{runs, w}], w} (widths in em
 * of the base size), each run {t, it, bf, tt, sc, size (a factor), shift (em, down)}.
 */
function readText(src) {
  const lines = [[]];
  const plain = { it: false, bf: false, tt: false, sc: false, size: 1, shift: 0 };
  let budget = 4000;
  const push = (t, st) => {
    if (!t) return;
    const line = lines[lines.length - 1];
    const last = line[line.length - 1];
    if (last && last.it === st.it && last.bf === st.bf && last.tt === st.tt && last.sc === st.sc && last.size === st.size && last.shift === st.shift) last.t += t;
    else line.push({ t, it: st.it, bf: st.bf, tt: st.tt, sc: st.sc, size: st.size, shift: st.shift });
  };
  const s = String(src).slice(0, 4000);

  /** One argument from k: [inner start, inner end, next index], or null. */
  const argAt = (k, e) => {
    while (k < e && (s[k] === ' ' || s[k] === '\n')) k++;
    if (k >= e) return null;
    if (s[k] === '{') {
      const q = closing(s, k, e);
      return q < 0 ? [k + 1, e, e] : [k + 1, q, q + 1];
    }
    if (s[k] === '\\') {
      let q = k + 1;
      while (q < e && /[A-Za-z]/.test(s[q])) q++;
      if (q === k + 1) q++;
      return [k, q, q];
    }
    const cp = s.codePointAt(k);
    const n = cp > 0xffff ? 2 : 1;
    return [k, k + n, k + n];
  };
  const optAt = (k, e) => {
    let j = k;
    while (j < e && s[j] === ' ') j++;
    if (s[j] !== '[') return k;
    const q = closing(s, j, e);
    return q < 0 ? k : q + 1;
  };

  /** [a, b) read in style `st` (in maths if `math`); returns nothing. */
  function walk(a, b, st, math, depth) {
    if (depth > MAX_NEST) return;
    let i = a;
    while (i < b) {
      if (--budget < 0) return;
      const c = s[i];
      if (c === '$' && !math) {
        const dbl = s[i + 1] === '$';
        const from = i + (dbl ? 2 : 1);
        let q = from;
        while (q < b && s[q] !== '$') q += s[q] === '\\' ? 2 : 1;
        walk(from, Math.min(q, b), { ...st, it: false }, true, depth + 1);
        i = Math.min(b, q + (dbl ? 2 : 1));
        continue;
      }
      if (c === '{') {
        const q = closing(s, i, b);
        const end = q < 0 ? b : q;
        walk(i + 1, end, { ...st }, math, depth + 1);
        i = end + 1;
        continue;
      }
      if (c === '}') { i++; continue; }
      if (c === '\\') {
        const n = s[i + 1];
        if (n === undefined) { i++; continue; }
        if (n === '\\') {
          lines.push([]);
          i = optAt(i + 2, b);
          continue;
        }
        if (!/[A-Za-z]/.test(n)) {
          i += 2;
          if (Object.hasOwn(SPACES, n)) push(SPACES[n], st);
          else if (Object.hasOwn(TEXT_ACCENTS, n) && !math) {
            const r = argAt(i, b);
            if (!r) continue;
            walk(r[0], r[1], st, math, depth + 1);
            push(TEXT_ACCENTS[n], st);
            i = r[2];
          } else if (n === '(') {
            const q = s.indexOf('\\)', i);
            const end = q < 0 || q > b ? b : q;
            walk(i, end, { ...st, it: false }, true, depth + 1);
            i = end + 2;
          } else if ('{}%$&#_ '.includes(n)) push(n, st);
          continue;
        }
        let q = i + 1;
        while (q < b && /[A-Za-z]/.test(s[q])) q++;
        const name = s.slice(i + 1, q);
        i = q;
        if (!math) while (i < b && s[i] === ' ') i++;
        i = command(name, i, b, st, math, depth);
        continue;
      }
      if (math) {
        if (c === '_' || c === '^') {
          const r = argAt(i + 1, b);
          if (!r) { i++; continue; }
          const sub = { ...st, size: st.size * 0.7, shift: st.shift + (c === '_' ? 0.22 : -0.38) * st.size };
          walk(r[0], r[1], sub, true, depth + 1);
          i = r[2];
          continue;
        }
        if (c === ' ' || c === '\n' || c === '\t' || c === '~') { i++; continue; }
        if (c === "'") { push('′', { ...st, it: false }); i++; continue; }
        if (c === '-') { push(' − ', { ...st, it: false }); i++; continue; }
        if (/[A-Za-z]/.test(c)) { push(c, st.upright ? st : { ...st, it: true }); i++; continue; }
        if (MATH_SPACED.has(c)) { push(` ${c} `, { ...st, it: false }); i++; continue; }
        if (c === ',' || c === ';') { push(`${c}\u2009`, { ...st, it: false }); i++; continue; }
        const cp = s.codePointAt(i);
        push(String.fromCodePoint(cp), { ...st, it: false });
        i += cp > 0xffff ? 2 : 1;
        continue;
      }
      // text
      if (c === '~') { push(' ', st); i++; continue; }
      if (c === '\n' || c === '\t' || c === ' ') {
        let q = i;
        while (q < b && (s[q] === ' ' || s[q] === '\n' || s[q] === '\t')) q++;
        push(' ', st);
        i = q;
        continue;
      }
      if (c === '-' && s[i + 1] === '-') {
        const em = s[i + 2] === '-';
        push(em ? '—' : '–', st);
        i += em ? 3 : 2;
        continue;
      }
      if (c === '`' && s[i + 1] === '`') { push('“', st); i += 2; continue; }
      if (c === "'" && s[i + 1] === "'") { push('”', st); i += 2; continue; }
      if (c === '`') { push('‘', st); i++; continue; }
      if (c === "'") { push('’', st); i++; continue; }
      const cp = s.codePointAt(i);
      push(String.fromCodePoint(cp), st);
      i += cp > 0xffff ? 2 : 1;
    }
  }

  /** The command \name at i (its arguments from there): returns where reading goes on. */
  function command(name, i, b, st, math, depth) {
    const arg = (k = i) => argAt(k, b);
    const inArg = (style, inMath) => {
      const r = arg();
      if (!r) return i;
      walk(r[0], r[1], style, inMath, depth + 1);
      return r[2];
    };
    if (Object.hasOwn(SPACES, name)) { push(SPACES[name], st); return i; }
    if (Object.hasOwn(FONT_SIZES, name)) { st.size = FONT_SIZES[name] / FS; return i; }
    switch (name) {
      case 'textbf': case 'mathbf': case 'boldsymbol': case 'bm': return inArg({ ...st, bf: true, ...(name === 'mathbf' ? { it: false, upright: true } : {}) }, math);
      case 'bfseries': case 'bf': st.bf = true; return i;
      case 'textit': case 'emph': case 'textsl': return inArg({ ...st, it: !st.it || name !== 'emph' }, false);
      case 'itshape': case 'it': case 'em': case 'slshape': st.it = true; return i;
      case 'texttt': return inArg({ ...st, tt: true }, false);
      case 'mathtt': return inArg({ ...st, tt: true, upright: true }, true);
      case 'ttfamily': case 'tt': st.tt = true; return i;
      case 'textsc': return inArg({ ...st, sc: true }, false);
      case 'scshape': st.sc = true; return i;
      case 'textrm': case 'textup': case 'textnormal': case 'textsf': case 'text': case 'mbox': case 'hbox': case 'textmd':
        return inArg({ ...st, it: false, upright: false }, false);
      case 'mathrm': case 'mathsf': case 'operatorname': case 'mathup': return inArg({ ...st, it: false, upright: true }, true);
      case 'mathit': return inArg({ ...st, it: true, upright: false }, true);
      case 'ensuremath': return inArg({ ...st, it: false }, true);
      case 'normalfont': case 'rmfamily': case 'upshape': case 'mdseries': Object.assign(st, { it: false, bf: false, tt: false, sc: false }); return i;
      case 'mathbb': case 'mathcal': case 'mathscr': case 'mathfrak': {
        const r = arg();
        if (!r) return i;
        const map = name === 'mathbb' ? BB : name === 'mathcal' || name === 'mathscr' ? CAL : {};
        const t = s.slice(r[0], r[1]).replace(/[^A-Za-z0-9]/g, '');
        push([...t].map((ch) => map[ch] ?? ch).join(''), { ...st, it: false });
        return r[2];
      }
      case 'textsubscript': return inArg({ ...st, size: st.size * 0.7, shift: st.shift + 0.22 * st.size }, false);
      case 'textsuperscript': return inArg({ ...st, size: st.size * 0.7, shift: st.shift - 0.38 * st.size }, false);
      case 'frac': case 'dfrac': case 'tfrac': case 'nicefrac': {
        const r1 = arg();
        if (!r1) return i;
        const r2 = arg(r1[2]);
        walk(r1[0], r1[1], st, true, depth + 1);
        push('/', { ...st, it: false });
        if (r2) walk(r2[0], r2[1], st, true, depth + 1);
        return r2 ? r2[2] : r1[2];
      }
      case 'sqrt': {
        const k = optAt(i, b);
        push('√', { ...st, it: false });
        const r = arg(k);
        if (!r) return k;
        push('(', { ...st, it: false });
        walk(r[0], r[1], st, true, depth + 1);
        push(')', { ...st, it: false });
        return r[2];
      }
      case 'not': {
        const r = arg();
        if (!r) return i;
        walk(r[0], r[1], st, math, depth + 1);
        push('̸', st);
        return r[2];
      }
      case 'href': {
        const r = arg();
        if (!r) return i;
        i = r[2];
        return inArg(st, math);
      }
      case 'url': case 'path': case 'detokenize': {
        const r = arg();
        if (!r) return i;
        push(s.slice(r[0], r[1]), { ...st, tt: true });
        return r[2];
      }
      case 'textcolor': case 'colorbox': {
        const r = arg();
        if (!r) return i;
        i = r[2];
        return inArg(st, math);
      }
      case 'color': case 'label': case 'ref': case 'hspace': case 'vspace': case 'phantom': case 'vphantom': case 'hphantom': case 'rule': {
        if (name === 'rule') { const r = arg(optAt(i, b)); return r ? (arg(r[2])?.[2] ?? r[2]) : i; }
        const r = arg(name === 'hspace' || name === 'vspace' ? (s[i] === '*' ? i + 1 : i) : i);
        if (r && name === 'hspace') push(' ', st);
        return r ? r[2] : i;
      }
      case 'left': case 'right': case 'big': case 'Big': case 'bigg': case 'Bigg': case 'bigl': case 'bigr': case 'Bigl': case 'Bigr': case 'middle':
      case 'limits': case 'nolimits': case 'displaystyle': case 'textstyle': case 'scriptstyle': case 'centering': case 'raggedright': case 'raggedleft':
      case 'strut': case 'protect': case 'relax': case 'noindent': case 'par': case 'mathstrut': case 'nobreak': case 'leavevmode':
        return i;
      case 'newline': case 'linebreak': case 'cr': lines.push([]); return i;
      default:
    }
    if (math) {
      if (MATH_FUNCS.has(name)) { push(name, { ...st, it: false }); return i; }
      if (Object.hasOwn(MATH_ACCENT, name)) {
        const r = arg();
        if (!r) return i;
        const before = lines[lines.length - 1].length;
        walk(r[0], r[1], st, true, depth + 1);
        const line = lines[lines.length - 1];
        if (line.length > before || line.length) {
          const last = line[line.length - 1];
          // (on each character of a short argument; else on the last)
          last.t = r[1] - r[0] <= 3 ? [...last.t].map((ch) => ch + MATH_ACCENT[name]).join('') : last.t + MATH_ACCENT[name];
        }
        return r[2];
      }
      const sym = mathSymbol(name);
      if (sym) {
        const cls = sym[0];
        const ch = sym.slice(1);
        const spaced = cls === 'b' || cls === 'r';
        push(spaced ? ` ${ch} ` : ch, { ...st, it: cls === 'g' || (cls === 'm' && ch !== '∂') });
        return i;
      }
    }
    if (Object.hasOwn(TEXT_SYMBOLS, name)) { push(TEXT_SYMBOLS[name], st); return i; }
    if (Object.hasOwn(TEXT_ACCENTS, name)) {
      const r = arg();
      if (!r) return i;
      walk(r[0], r[1], st, math, depth + 1);
      push(TEXT_ACCENTS[name], st);
      return r[2];
    }
    const sym = mathSymbol(name);
    if (sym) { push(sym.slice(1), st); return i; }
    // not known: its arguments' text
    let k = optAt(i, b);
    for (let n = 0; n < 4; n++) {
      if (s[k] !== '{') break;
      const r = arg(k);
      walk(r[0], r[1], st, math, depth + 1);
      k = r[2];
    }
    return k;
  }

  walk(0, s.length, { ...plain }, false, 0);
  const out = lines.map((runs) => {
    // (spaces at a line's ends are none)
    while (runs.length && !runs[0].t.trim()) runs.shift();
    while (runs.length && !runs[runs.length - 1].t.trim()) runs.pop();
    if (runs.length) {
      runs[0].t = runs[0].t.replace(/^\s+/, '');
      runs[runs.length - 1].t = runs[runs.length - 1].t.replace(/\s+$/, '');
    }
    for (const r of runs) r.t = r.t.normalize('NFC');
    const w = runs.reduce((n, r) => n + [...r.t].reduce((m, ch) => m + charWidth(ch), 0) * r.size * (r.bf ? 1.08 : 1) * (r.tt ? 1.05 : 1), 0);
    return { runs, w };
  });
  while (out.length > 1 && !out[out.length - 1].runs.length) out.pop();
  const empty = out.every((l) => !l.runs.length);
  return { lines: empty ? [] : out, w: Math.max(0, ...out.map((l) => l.w)) };
}

// ---------------------------------------------------------------- the state: what options set

function rootState() {
  return {
    styles: Object.assign(Object.create(null), {
      'every edge': 'draw', 'help lines': 'color=gray, line width=0.2pt', 'every loop': '', 'every state': '', 'every node': '',
    }),
    color: null, drawColor: null, fillColor: null, textColor: null, draw: false, fill: false,
    lw: 0.4, dash: null, opacity: 1, drawOpacity: 1, fillOpacity: 1, textOpacity: 1,
    tip: 'to', arrows: [null, null], shorten: [0, 0], double: false, doubleDistance: 0.6, rounded: 0,
    bend: null, bendAngle: 30, out: null, in: null, relative: false, looseness: 1, inLooseness: null, outLooseness: null, minDistance: null, loop: false,
    shape: 'rectangle', innerX: 3.333, innerY: 3.333, minW: 0, minH: 0, fs: FS, bold: false, italic: false, align: null, textWidth: null,
    anchor: null, place: null, placeShift: 0, pos: null, auto: null, swap: false, sloped: false,
    initial: false, initialText: 'start', initialWhere: 180, initialDistance: 3 * 0.43 * FS, accepting: false, acceptingByArrow: false,
    acceptingText: '', acceptingWhere: 0, acceptingDistance: 3 * 0.43 * FS,
    nodeDist: { v: CM, h: CM, single: true }, onGrid: false, positioning: null, oldOf: null, labels: [], name: null,
    tf: IDENTITY, xv: [CM, 0], yv: [0, CM], zv: [-0.385 * CM, -0.385 * CM],
    radius: null, xRadius: null, yRadius: null, startAngle: null, endAngle: null, deltaAngle: null, step: [CM, CM],
  };
}

const clone = (st) => ({ ...st });
const fork = (st) => ({ ...st, styles: Object.create(st.styles) });

const DIRECTIONS = {
  above: [0, 1], below: [0, -1], left: [-1, 0], right: [1, 0], 'above left': [-1, 1], 'above right': [1, 1], 'below left': [-1, -1], 'below right': [1, -1],
  'left above': [-1, 1], 'right above': [1, 1], 'left below': [-1, -1], 'right below': [1, -1],
};
// the anchor a node placed `above` etc. of a point is put on
const PLACE_ANCHOR = {
  above: 'south', below: 'north', left: 'east', right: 'west', 'above left': 'south east', 'above right': 'south west',
  'below left': 'north east', 'below right': 'north west', 'left above': 'south east', 'right above': 'south west', 'left below': 'north east', 'right below': 'north west',
};
const WHERE = { left: 180, right: 0, above: 90, below: 270 };
const LINE_WIDTHS = { 'ultra thin': 0.1, 'very thin': 0.2, thin: 0.4, semithick: 0.6, thick: 0.8, 'very thick': 1.2, 'ultra thick': 1.6 };
const DASHES = {
  solid: null, dashed: [3, 3], 'densely dashed': [3, 2], 'loosely dashed': [3, 6], dotted: [0.4, 2], 'densely dotted': [0.4, 1],
  'loosely dotted': [0.4, 4], 'dash dot': [3, 2, 0.4, 2], 'dashdotted': [3, 2, 0.4, 2], 'densely dash dot': [3, 1, 0.4, 1],
};
const POS = { midway: 0.5, 'near start': 0.25, 'near end': 0.75, 'very near start': 0.125, 'very near end': 0.875, 'at start': 0, 'at end': 1 };
// keys that change nothing drawn here
const IGNORED_KEYS = new Set(('baseline remember picture overlay transform shape outer sep outer xsep outer ysep inner frame sep line cap line join '
  + 'miter limit text depth text height trim left trim right execute at begin node execute at end node every picture node contents '
  + 'allow upside down text opacity font family background rectangle framed show background rectangle tight background '
  + 'every to every path every circle every rectangle anchor border use as bounding box name prefix name suffix even odd rule nonzero rule '
  + 'node font auto shift every matrix minimum depth arrows.meta every child every label every pin pin distance label position '
  + 'state with output state without output initial by arrow accepting by double rotate fit every initial by arrow every accepting by arrow '
  + 'text centered text badly centered text ragged text justified').split(' '));

/** A placement's value: `of q0`, `2cm of q0`, `1cm and 2cm of q0` → {dist, of}; else null. */
function ofSpec(v) {
  const m = /^(?:(.*?)\s+)?of\s+(.+)$/s.exec(v.trim());
  if (!m) return null;
  let dist = null;
  if (m[1]) {
    const parts = m[1].split(/\s+and\s+/);
    const a = dim(parts[0]);
    const b = parts.length > 1 ? dim(parts[1]) : a;
    if (a !== null && b !== null) dist = { v: a, h: b, single: parts.length === 1 };
  }
  return { dist, of: m[2].trim().replace(/^\((.*)\)$/s, '$1').trim() };
}

// ---------------------------------------------------------------- the picture

class Picture {
  constructor(opts) {
    this.nodes = new Map();
    this.items = [];
    this.box = [Infinity, Infinity, -Infinity, -Infinity];
    this.drawn = 0;
    this.unsupported = 0;
    this.work = 0;
    this.rounds = 0;
    this.stop = false;
    this.colours = opts.colours instanceof Map ? opts.colours : new Map(Object.entries(opts.colours ?? {}));
    this.lastColour = null;
  }

  extend(p, r = 0) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
    const b = this.box;
    b[0] = Math.min(b[0], p[0] - r);
    b[1] = Math.min(b[1], p[1] - r);
    b[2] = Math.max(b[2], p[0] + r);
    b[3] = Math.max(b[3], p[1] + r);
  }

  push(item) {
    if (this.items.length >= MAX_ITEMS) { this.stop = true; this.truncated = true; return; }
    this.items.push(item);
  }

  // ---- options

  /** The options `text` applied to `st` (in place). */
  options(st, text, depth = 0) {
    if (!text || depth > MAX_NEST) return;
    for (const raw of splitTop(text)) {
      const item = raw.trim();
      if (!item) continue;
      const eq = findTop(item, '=');
      let k = (eq < 0 ? item : item.slice(0, eq)).trim().replace(/\s+/g, ' ').replace(/^\/tikz\//, '');
      const v = eq < 0 ? null : item.slice(eq + 1).trim();
      // (a style's definition)
      const def = /^(.+?)\/\.(style|append style|prefix style|estyle|code|default|style \d+ args|style args|style n args|is family|unknown|search also|cd|try)$/.exec(k);
      if (def) {
        const name = def[1].trim().replace(/^\/tikz\//, '');
        if (def[2] === 'style' || def[2] === 'estyle') st.styles[name] = unbrace(v ?? '');
        else if (def[2] === 'append style') st.styles[name] = `${st.styles[name] ?? ''},${unbrace(v ?? '')}`;
        else if (def[2] === 'prefix style') st.styles[name] = `${unbrace(v ?? '')},${st.styles[name] ?? ''}`;
        continue;
      }
      if (k.startsWith('/')) k = k.replace(/^\/[^/]*\//, '');
      this.key(st, k, v, depth);
    }
  }

  key(st, k, v, depth) {
    // a style of the document's
    if (k in st.styles && typeof st.styles[k] === 'string') {
      const body = st.styles[k];
      this.options(st, v !== null ? body.replace(/#1/g, unbrace(v)) : body.replace(/#1/g, ''), depth + 1);
      if (k === 'state' || k === 'state without output' || k === 'state with output') this.options(st, st.styles['every state'], depth + 1);
      return;
    }
    const d = (x) => dim(x, st.fs);
    if (v === null) {
      if (Object.hasOwn(LINE_WIDTHS, k)) { st.lw = LINE_WIDTHS[k]; return; }
      if (Object.hasOwn(DASHES, k)) { st.dash = DASHES[k]; return; }
      if (Object.hasOwn(POS, k)) { st.pos = POS[k]; return; }
      if (Object.hasOwn(DIRECTIONS, k)) { this.place(st, k, null); return; }
      const arrows = k.includes('-') ? arrowSpec(k) : null;
      if (arrows) { st.arrows = arrows; return; }
      if (mixture(k, this)) { st.color = k; return; }
    }
    switch (k) {
      case 'draw':
        if (v === 'none') st.draw = false;
        else { st.draw = true; if (v) st.drawColor = v; }
        return;
      case 'fill':
        if (v === 'none') st.fill = false;
        else { st.fill = true; if (v) st.fillColor = v; }
        return;
      case 'filldraw': st.fill = true; st.draw = true; if (v) { st.fillColor = v; st.drawColor = v; } return;
      case 'color': if (v) st.color = v; return;
      case 'text': if (v) st.textColor = v; return;
      case 'line width': { const x = d(v); if (x !== null) st.lw = Math.max(0, x); return; }
      case 'dash pattern': {
        const parts = [...String(v).matchAll(/(on|off)\s*([^\s]+(?:\s*(?:pt|cm|mm))?)/g)].map((m) => d(m[2]));
        st.dash = parts.length && parts.every((x) => x !== null) ? parts.map((x) => Math.max(0, x)) : null;
        return;
      }
      case 'opacity': { const x = num(v); if (x !== null) { st.opacity = clamp01(x); } return; }
      case 'draw opacity': { const x = num(v); if (x !== null) st.drawOpacity = clamp01(x); return; }
      case 'fill opacity': { const x = num(v); if (x !== null) st.fillOpacity = clamp01(x); return; }
      case 'text opacity': { const x = num(v); if (x !== null) st.textOpacity = clamp01(x); return; }
      case 'arrows': { const a = v ? arrowSpec(unbrace(v)) : null; if (a) st.arrows = a; return; }
      case '>': { const t = tipKind(v ?? ''); if (t) st.tip = t; return; }
      case 'shorten >': { const x = d(v); if (x !== null) st.shorten = [st.shorten[0], x]; return; }
      case 'shorten <': { const x = d(v); if (x !== null) st.shorten = [x, st.shorten[1]]; return; }
      case 'double': st.double = v !== 'none' && v !== 'false'; return;
      case 'double distance': { const x = d(v); if (x !== null) { st.doubleDistance = Math.max(0, x); st.double = true; } return; }
      case 'rounded corners': { const x = v ? d(v) : 4; if (x !== null) st.rounded = Math.max(0, x); return; }
      case 'sharp corners': st.rounded = 0; return;
      // curves
      case 'bend left': case 'bend right': {
        const a = v ? num(v) : st.bendAngle;
        if (a !== null) st.bend = k === 'bend left' ? a : -a;
        return;
      }
      case 'bend angle': { const a = num(v); if (a !== null) st.bendAngle = a; return; }
      case 'out': { const a = num(v); if (a !== null) { st.out = a; st.bend = null; } return; }
      case 'in': { const a = num(v); if (a !== null) { st.in = a; st.bend = null; } return; }
      case 'relative': st.relative = v !== 'false'; return;
      case 'looseness': { const x = num(v); if (x !== null) { st.looseness = x; st.inLooseness = null; st.outLooseness = null; } return; }
      case 'in looseness': { const x = num(v); if (x !== null) st.inLooseness = x; return; }
      case 'out looseness': { const x = num(v); if (x !== null) st.outLooseness = x; return; }
      case 'min distance': { const x = d(v); if (x !== null) st.minDistance = x; return; }
      case 'distance': { const x = d(v); if (x !== null) st.minDistance = x; return; }
      case 'loop': this.loop(st, null, depth); return;
      case 'loop above': case 'loop below': case 'loop left': case 'loop right': this.loop(st, k.slice(5), depth); return;
      // transformations
      case 'scale': { const x = num(v); if (x) st.tf = compose(st.tf, [x, 0, 0, x, 0, 0]); return; }
      case 'xscale': { const x = num(v); if (x) st.tf = compose(st.tf, [x, 0, 0, 1, 0, 0]); return; }
      case 'yscale': { const x = num(v); if (x) st.tf = compose(st.tf, [1, 0, 0, x, 0, 0]); return; }
      case 'xshift': { const x = d(v); if (x !== null) st.tf = compose(st.tf, [1, 0, 0, 1, x, 0]); return; }
      case 'yshift': { const x = d(v); if (x !== null) st.tf = compose(st.tf, [1, 0, 0, 1, 0, x]); return; }
      case 'shift': {
        const p = v ? this.coordinate(unbrace(v).replace(/^\((.*)\)$/s, '$1'), { ...st, tf: IDENTITY }) : null;
        if (p) st.tf = compose(st.tf, [1, 0, 0, 1, p[0], p[1]]);
        return;
      }
      case 'rotate': {
        const a = num(v);
        if (a !== null) {
          const c = Math.cos(a * DEG);
          const s = Math.sin(a * DEG);
          st.tf = compose(st.tf, [c, s, -s, c, 0, 0]);
        }
        return;
      }
      case 'x': case 'y': case 'z': {
        const r = v ? evalExpr(unbrace(v), st.fs) : null;
        let vec = null;
        if (r) vec = r.unit ? (k === 'x' ? [r.v, 0] : k === 'y' ? [0, r.v] : [r.v * -0.7071, r.v * -0.7071]) : (k === 'x' ? [r.v * CM, 0] : k === 'y' ? [0, r.v * CM] : [r.v * -0.385 * CM, r.v * -0.385 * CM]);
        else if (v) vec = this.coordinate(unbrace(v).replace(/^\((.*)\)$/s, '$1'), { ...st, tf: IDENTITY });
        if (vec) st[`${k}v`] = vec;
        return;
      }
      case 'step': {
        const p = v && /^\s*\(/.test(v) ? this.coordinate(v.trim().replace(/^\((.*)\)$/s, '$1'), { ...st, tf: IDENTITY }) : null;
        const x = p ? null : evalExpr(v ?? '', st.fs);
        if (p) st.step = [Math.abs(p[0]), Math.abs(p[1])];
        else if (x) st.step = x.unit ? [x.v, x.v] : [x.v * len(st.xv), x.v * len(st.yv)];
        return;
      }
      case 'radius': { const x = evalExpr(v ?? '', st.fs); if (x) { st.radius = x; } return; }
      case 'x radius': { const x = evalExpr(v ?? '', st.fs); if (x) st.xRadius = x; return; }
      case 'y radius': { const x = evalExpr(v ?? '', st.fs); if (x) st.yRadius = x; return; }
      case 'start angle': st.startAngle = num(v); return;
      case 'end angle': st.endAngle = num(v); return;
      case 'delta angle': st.deltaAngle = num(v); return;
      // nodes
      case 'circle': case 'rectangle': case 'ellipse': case 'coordinate': st.shape = k; return;
      case 'shape': if (['circle', 'rectangle', 'ellipse', 'coordinate'].includes(v)) st.shape = v; else st.shape = 'rectangle'; return;
      case 'rounded rectangle': st.shape = 'rectangle'; st.rounded = 6; return;
      case 'inner sep': { const x = d(v); if (x !== null) { st.innerX = x; st.innerY = x; } return; }
      case 'inner xsep': { const x = d(v); if (x !== null) st.innerX = x; return; }
      case 'inner ysep': { const x = d(v); if (x !== null) st.innerY = x; return; }
      case 'minimum size': { const x = d(v); if (x !== null) { st.minW = x; st.minH = x; } return; }
      case 'minimum width': { const x = d(v); if (x !== null) st.minW = x; return; }
      case 'minimum height': { const x = d(v); if (x !== null) st.minH = x; return; }
      case 'text width': { const x = d(v); if (x !== null) st.textWidth = x; return; }
      case 'align': st.align = v === 'left' || v === 'flush left' ? 'left' : v === 'right' || v === 'flush right' ? 'right' : 'center'; return;
      case 'font': this.font(st, v ?? ''); return;
      case 'anchor': st.anchor = v; st.place = null; st.auto = null; return;
      case 'auto': st.auto = v === 'false' ? null : v === 'right' ? 'right' : 'left'; if (st.auto) { st.anchor = null; st.place = null; } return;
      case 'swap': case "'": st.swap = !st.swap; return;
      case 'sloped': st.sloped = true; return;
      case 'pos': { const x = num(v); if (x !== null) st.pos = x; return; }
      case 'name': if (v) st.name = unbrace(v); return;
      case 'label': case 'pin': if (v) st.labels = [...st.labels, unbrace(v)]; return;
      case 'node distance': {
        const parts = String(v ?? '').split(/\s+and\s+/);
        const a = d(parts[0]);
        const b = parts.length > 1 ? d(parts[1]) : a;
        if (a !== null && b !== null) st.nodeDist = { v: a, h: b, single: parts.length === 1 };
        return;
      }
      case 'on grid': st.onGrid = v !== 'false'; return;
      // the automata library
      case 'state': case 'state without output': case 'state with output':
        st.shape = 'circle';
        st.draw = true;
        st.minW = 2.5 * st.fs;
        st.minH = 2.5 * st.fs;
        this.options(st, st.styles['every state'], depth + 1);
        return;
      case 'initial': st.initial = v !== 'false'; return;
      case 'initial text': st.initialText = v ?? ''; return;
      case 'initial where': if (Object.hasOwn(WHERE, v)) st.initialWhere = WHERE[v]; return;
      case 'initial above': case 'initial below': case 'initial left': case 'initial right': st.initial = true; st.initialWhere = WHERE[k.slice(8)]; return;
      case 'initial distance': { const x = d(v); if (x !== null) st.initialDistance = x; return; }
      case 'initial angle': { const a = num(v); if (a !== null) st.initialWhere = a; return; }
      case 'accepting': st.accepting = v !== 'false'; return;
      case 'accepting by arrow': st.acceptingByArrow = true; return;
      case 'accepting text': st.acceptingText = v ?? ''; return;
      case 'accepting where': if (Object.hasOwn(WHERE, v)) st.acceptingWhere = WHERE[v]; return;
      case 'accepting above': case 'accepting below': case 'accepting left': case 'accepting right':
        st.accepting = true; st.acceptingWhere = WHERE[k.slice(10)]; return;
      case 'accepting distance': { const x = d(v); if (x !== null) st.acceptingDistance = x; return; }
      case 'accepting angle': { const a = num(v); if (a !== null) st.acceptingWhere = a; return; }
      default:
    }
    if (Object.hasOwn(DIRECTIONS, k)) { this.place(st, k, v); return; }
    // the old placement: right of=q0
    const old = /^(above|below|left|right|above left|above right|below left|below right) of$/.exec(k);
    if (old && v) { st.oldOf = { dir: old[1], of: unbrace(v) }; st.positioning = null; return; }
    if (IGNORED_KEYS.has(k) || /^every [\w ]+$/.test(k)) return;
    if (/^(?:font|text|draw|fill)$/.test(k)) return;
    this.unknownKeys = (this.unknownKeys ?? 0) + 1;
  }

  loop(st, where, depth) {
    st.loop = true;
    st.looseness = 8;
    st.minDistance = 5 * CM / 10;
    st.bend = null;
    if (where) {
      const a = WHERE[where];
      st.out = a + 15;
      st.in = a - 15;
      this.place(st, where, null);
    }
    this.options(st, st.styles['every loop'], depth + 1);
  }

  place(st, k, v) {
    st.anchor = null;
    st.auto = null;
    if (v) {
      const of = ofSpec(unbrace(v));
      if (of) {
        st.positioning = { dir: k, ...of };
        st.oldOf = null;
        st.place = null;
        return;
      }
    }
    st.place = k;
    st.placeShift = v ? (dim(unbrace(v), st.fs) ?? 0) : 0;
  }

  font(st, v) {
    for (const m of String(v).matchAll(/\\([A-Za-z]+)/g)) {
      const n = m[1];
      if (Object.hasOwn(FONT_SIZES, n)) st.fs = FONT_SIZES[n];
      else if (n === 'bfseries' || n === 'bf') st.bold = true;
      else if (n === 'itshape' || n === 'it' || n === 'slshape') st.italic = true;
      else if (n === 'normalfont') { st.bold = false; st.italic = false; }
    }
  }

  // ---- coordinates

  /** A coordinate's text (inside its parentheses) in state `st`: [x, y] (pt, the picture's), or null. */
  coordinate(t, st, info = null) {
    t = t.trim();
    if (!t) return null;
    if (t[0] === '[') {
      const q = closing(t, 0);
      if (q < 0) return null;
      const s2 = clone(st);
      this.options(s2, t.slice(1, q));
      const p = this.coordinate(t.slice(q + 1), s2, info);
      // (a named node's point, shifted as the options say)
      if (p && info?.node) {
        info.node = null;
        const o = apply(s2.tf, [0, 0]);
        const o0 = apply(st.tf, [0, 0]);
        return add(p, sub(o, o0));
      }
      return p;
    }
    if (t[0] === '$' && t[t.length - 1] === '$' && t.length > 1) return this.calc(t.slice(1, -1), st);
    // (a |- b): a's x, b's y; (a -| b): b's x, a's y
    for (const op of ['|-', '-|']) {
      const k = findTop(t, op);
      if (k > 0) {
        const a = this.coordinate(stripParens(t.slice(0, k)), st);
        const b = this.coordinate(stripParens(t.slice(k + 2)), st);
        if (!a || !b) return null;
        return op === '|-' ? [a[0], b[1]] : [b[0], a[1]];
      }
    }
    const parts = splitTop(t);
    if (parts.length >= 2) {
      const x = evalExpr(parts[0], st.fs);
      const y = evalExpr(parts[1], st.fs);
      if (!x || !y) return null;
      let p = add(x.unit ? [x.v, 0] : mul(st.xv, x.v), y.unit ? [0, y.v] : mul(st.yv, y.v));
      if (parts.length > 2) {
        const z = evalExpr(parts[2], st.fs);
        if (!z) return null;
        p = add(p, z.unit ? mul([-0.7071, -0.7071], z.v) : mul(st.zv, z.v));
      }
      return apply(st.tf, p);
    }
    const colon = findTop(t, ':');
    if (colon > 0) {
      const a = num(t.slice(0, colon));
      if (a !== null) {
        const rs = t.slice(colon + 1).split(/\s+and\s+/);
        const rx = evalExpr(rs[0], st.fs);
        const ry = rs.length > 1 ? evalExpr(rs[1], st.fs) : rx;
        if (!rx || !ry) return null;
        const c = Math.cos(a * DEG);
        const s = Math.sin(a * DEG);
        const p = add(rx.unit ? [rx.v * c, 0] : mul(st.xv, rx.v * c), ry.unit ? [0, ry.v * s] : mul(st.yv, ry.v * s));
        return apply(st.tf, p);
      }
    }
    // a node, or one of its anchors
    const node = this.nodes.get(t);
    if (node) {
      if (info) info.node = node;
      return [node.x, node.y];
    }
    const dot = t.lastIndexOf('.');
    if (dot > 0) {
      const n = this.nodes.get(t.slice(0, dot).trim());
      if (n) {
        const v = anchorVec(n, t.slice(dot + 1).trim());
        if (v) return add([n.x, n.y], v);
      }
    }
    return null;
  }

  /** calc's ($ … $): sums of (factors times) coordinates, each perhaps partway to another (!0.5!). */
  calc(t, st) {
    let i = 0;
    let acc = [0, 0];
    let any = false;
    const ws = () => { while (i < t.length && /\s/.test(t[i])) i++; };
    let guard = 0;
    while (i < t.length && guard++ < 64) {
      ws();
      let sign = 1;
      if (t[i] === '+' || t[i] === '-') { sign = t[i] === '-' ? -1 : 1; i++; ws(); }
      const open = t.indexOf('(', i);
      if (open < 0) return null;
      let factor = 1;
      const pre = t.slice(i, open).trim();
      if (pre) {
        if (!pre.endsWith('*')) return null;
        const f = num(pre.slice(0, -1));
        if (f === null) return null;
        factor = f;
      }
      const q = closing(t, open);
      if (q < 0) return null;
      let p = this.coordinate(t.slice(open + 1, q), st);
      if (!p) return null;
      i = q + 1;
      ws();
      while (t[i] === '!') {
        const bang = t.indexOf('!', i + 1);
        if (bang < 0) return null;
        const k = num(t.slice(i + 1, bang));
        i = bang + 1;
        ws();
        if (t[i] !== '(' || k === null) return null;
        const q2 = closing(t, i);
        if (q2 < 0) return null;
        const b = this.coordinate(t.slice(i + 1, q2), st);
        if (!b) return null;
        p = add(p, mul(sub(b, p), k));
        i = q2 + 1;
        ws();
      }
      acc = add(acc, mul(p, sign * factor));
      any = true;
      ws();
    }
    return any ? acc : null;
  }

  // ---- nodes

  /**
   * A node: `desc` ({opts, name, at, text}) in the path's state `pathSt`, at `where`: {seg, t}
   * (on a path's segment), or {point} (the current point). Returns it, drawn, or null.
   */
  node(desc, pathSt, where) {
    const st = fork(pathSt);
    Object.assign(st, {
      draw: false, fill: false, double: false, arrows: [null, null], shorten: [0, 0], labels: [], name: null, positioning: null, oldOf: null,
      initial: false, accepting: false, acceptingByArrow: false, dash: null, shape: 'rectangle', minW: 0, minH: 0,
    });
    // (a loop's or an edge's placement holds for its nodes; a path's curve does not)
    this.options(st, st.styles['every node']);
    for (const o of desc.opts) this.options(st, o);
    const name = desc.name ?? st.name;
    const text = readText(desc.text ?? '');
    const fs = st.fs;
    const lh = 1.2 * fs;
    const tw = st.textWidth ?? text.w * fs;
    const th = text.lines.length ? 0.94 * fs + (text.lines.length - 1) * lh : 0;
    const n = { name, x: 0, y: 0, shape: st.shape, st, text, fs, tw, th, lw: st.draw ? st.lw : 0 };
    const ix = st.innerX;
    const iy = st.innerY;
    if (st.shape === 'circle') {
      n.r = Math.max(Math.hypot(tw, th) / 2 + Math.max(ix, iy), st.minW / 2, st.minH / 2);
      n.w = n.h = 2 * n.r;
    } else if (st.shape === 'ellipse') {
      n.rx = Math.max((tw / 2) * Math.SQRT2 + ix, st.minW / 2);
      n.ry = Math.max((th / 2) * Math.SQRT2 + iy, st.minH / 2);
      n.w = 2 * n.rx;
      n.h = 2 * n.ry;
    } else if (st.shape === 'coordinate') {
      n.w = n.h = 0;
    } else {
      n.w = Math.max(tw + 2 * ix, st.minW);
      n.h = Math.max(th + 2 * iy, st.minH);
    }
    // where it is
    let at = null;
    let anchor = st.anchor ?? (st.place ? PLACE_ANCHOR[st.place] : null);
    let rotate = 0;
    const shiftOf = () => sub(apply(st.tf, [0, 0]), apply(pathSt.tf, [0, 0]));
    if (st.positioning) {
      const ref = this.reference(st.positioning.of);
      if (!ref) { this.unsupported++; return null; }
      const [dx, dy] = DIRECTIONS[st.positioning.dir];
      const nd = st.positioning.dist ?? st.nodeDist;
      const diag = dx && dy;
      const f = diag && nd.single ? Math.SQRT1_2 : 1;
      const shift = [dx * nd.h * f, dy * nd.v * f];
      if (st.onGrid) {
        at = add(ref.point, shift);
        anchor = 'center';
      } else {
        at = add(ref.node ? add([ref.node.x, ref.node.y], anchorVec(ref.node, PLACE_ANCHOR[st.positioning.dir].replace(/north|south|east|west/g, (w) => OPPOSITE[w]))) : ref.point, shift);
        anchor = PLACE_ANCHOR[st.positioning.dir];
      }
      at = add(at, shiftOf());
    } else if (st.oldOf) {
      const ref = this.reference(st.oldOf.of);
      if (!ref) { this.unsupported++; return null; }
      const [dx, dy] = DIRECTIONS[st.oldOf.dir];
      const f = dx && dy ? Math.SQRT1_2 : 1;
      at = add(add(ref.point, [dx * st.nodeDist.h * f, dy * st.nodeDist.v * f]), shiftOf());
      anchor = 'center';
    } else if (desc.at) {
      at = this.coordinate(desc.at, st);
      if (!at) { this.unsupported++; return null; }
    } else if (where?.seg) {
      const t = st.pos ?? where.t ?? 1;
      at = add(segAt(where.seg, t), shiftOf());
      const d = segDir(where.seg, t);
      if (st.sloped) {
        rotate = angleOf(d);
        if (rotate > 90.01) rotate -= 180;
        else if (rotate < -90.01) rotate += 180;
      }
      if (!anchor && st.auto) {
        const left = (st.auto === 'left') !== st.swap;
        // the side of the label, and so the anchor facing the path
        const side = angleOf(d) + (left ? 90 : -90);
        anchor = st.sloped ? (Math.abs(((side - rotate) % 360 + 360) % 360 - 90) < 1 ? 'south' : 'north') : compass(side + 180);
      }
    } else {
      at = where?.point ? add(where.point, shiftOf()) : apply(st.tf, [0, 0]);
    }
    anchor ??= 'center';
    if (st.place && st.placeShift) {
      const [dx, dy] = DIRECTIONS[st.place];
      at = add(at, [dx * st.placeShift, dy * st.placeShift]);
    }
    const av = st.sloped && rotate ? rotateVec(anchorVec(n, anchor) ?? [0, 0], rotate) : anchorVec(n, anchor) ?? [0, 0];
    n.x = at[0] - av[0];
    n.y = at[1] - av[1];
    n.rotate = rotate;
    if (name) this.nodes.set(name, n);
    this.drawNode(n);
    // what the automata library and label= add
    if (st.initial) this.initialArrow(n, st);
    if (st.accepting && st.acceptingByArrow) this.acceptingArrow(n, st);
    for (const l of st.labels) this.label(n, l, st);
    return n;
  }

  /** A node named by `of` (a name or name.anchor): {point, node}; null if none. */
  reference(of) {
    const t = of.trim();
    const n = this.nodes.get(t);
    if (n) return { point: [n.x, n.y], node: n };
    const dot = t.lastIndexOf('.');
    if (dot > 0) {
      const m = this.nodes.get(t.slice(0, dot).trim());
      const v = m && anchorVec(m, t.slice(dot + 1).trim());
      if (v) return { point: add([m.x, m.y], v), node: null };
    }
    const p = this.coordinate(t, rootState());
    return p ? { point: p, node: null } : null;
  }

  drawNode(n) {
    const st = n.st;
    const stroke = st.draw ? paintOf(mixture(st.drawColor ?? st.color ?? 'black', this)) : null;
    const fill = st.fill ? paintOf(mixture(st.fillColor ?? st.color ?? 'black', this)) : null;
    if (n.shape !== 'coordinate' && (stroke || fill)) {
      this.push({ kind: 'shape', n, stroke, fill, accepting: st.accepting && !st.acceptingByArrow });
      this.drawn++;
    }
    if (n.shape !== 'coordinate') {
      const r = st.draw ? st.lw / 2 : 0;
      this.extend([n.x - n.w / 2, n.y - n.h / 2], r);
      this.extend([n.x + n.w / 2, n.y + n.h / 2], r);
    }
    if (n.text.lines.length) {
      const colour = paintOf(mixture(st.textColor ?? st.color ?? 'black', this));
      this.push({ kind: 'text', n, colour });
      this.drawn++;
    }
  }

  initialArrow(n, st) {
    const w = st.initialWhere;
    const b = border(n, w);
    const p = add(b, mul(dir(w), st.initialDistance));
    const ast = { ...st, draw: true, fill: false, arrows: [null, 'default'], shorten: [0, 0], dash: null, double: false };
    this.pathItem([{ start: p, segs: [{ type: 'L', from: p, p: b }] }], ast);
    if (st.initialText) {
      this.node({ opts: [`anchor=${compass(w + 180)}`, 'draw=none,fill=none,shape=rectangle,minimum size=0pt'], text: st.initialText, name: null, at: null }, { ...rootState(), styles: st.styles, color: st.color, textColor: st.textColor, fs: st.fs }, { point: p });
    }
  }

  acceptingArrow(n, st) {
    const w = st.acceptingWhere;
    const b = border(n, w);
    const p = add(b, mul(dir(w), st.acceptingDistance));
    const ast = { ...st, draw: true, fill: false, arrows: [null, 'default'], shorten: [0, 0], dash: null, double: false };
    this.pathItem([{ start: b, segs: [{ type: 'L', from: b, p }] }], ast);
    if (st.acceptingText) {
      this.node({ opts: [`anchor=${compass(w + 180)}`, 'draw=none,fill=none,shape=rectangle,minimum size=0pt'], text: st.acceptingText, name: null, at: null }, { ...rootState(), styles: st.styles, color: st.color, fs: st.fs }, { point: p });
    }
  }

  /** label=[opts]above:text, label=30:text, label=text (above). */
  label(n, spec, st) {
    let s = spec.trim();
    const opts = [];
    if (s[0] === '[') {
      const q = closing(s, 0);
      if (q < 0) return;
      opts.push(s.slice(1, q));
      s = s.slice(q + 1);
    }
    let angle = 90;
    const colon = findTop(s, ':');
    if (colon >= 0) {
      const w = s.slice(0, colon).trim();
      const a = Object.hasOwn(DIRECTIONS, w) ? angleOf(DIRECTIONS[w]) : num(w);
      if (a !== null) { angle = a; s = s.slice(colon + 1); }
    }
    const p = add([n.x, n.y], border(n, angle, true));
    this.node({ opts: [st.styles['every label'] ?? '', ...opts, `anchor=${compass(angle + 180)}`], text: unbrace(s), name: null, at: null },
      { ...rootState(), styles: st.styles, color: st.color, textColor: st.textColor, fs: st.fs }, { point: p });
  }

  // ---- paths

  /** A path's subpaths ({start, segs, closed}) drawn in `st` (its arrows, its line); nothing if it draws nothing. */
  pathItem(subs, st) {
    subs = subs.filter((s) => s.segs.length);
    if (!subs.length || (!st.draw && !st.fill)) return;
    const stroke = st.draw ? paintOf(mixture(st.drawColor ?? st.color ?? 'black', this)) : null;
    const fill = st.fill ? paintOf(mixture(st.fillColor ?? st.color ?? 'black', this)) : null;
    const tips = st.draw ? this.tips(subs, st) : [];
    for (const s of subs) {
      this.extend(s.start, st.lw);
      for (const g of s.segs) {
        this.extend(g.p, st.lw);
        if (g.type === 'C') for (const t of [0.25, 0.5, 0.75]) this.extend(bezier(g.from, g.c1, g.c2, g.p, t), st.lw);
      }
    }
    for (const t of tips) for (const p of t.points) this.extend(p, st.lw);
    this.push({ kind: 'path', subs, st, stroke, fill, tips });
    this.drawn++;
  }

  /** The arrow tips of a path (its first subpath's start, its last one's end), its ends drawn back to them. */
  tips(subs, st) {
    const out = [];
    const kind = (k) => (k === 'default' ? st.tip : k);
    const first = subs[0];
    const last = subs[subs.length - 1];
    const [k0, k1] = st.arrows.map((k) => (k ? kind(k) : null));
    const end = (s, atStart, k, shorten) => {
      if (s.closed || !s.segs.length || (!k && !shorten)) return;
      const g = atStart ? s.segs[0] : s.segs[s.segs.length - 1];
      const p = atStart ? g.from : g.p;
      const toward = g.type === 'C' ? (atStart ? (same(g.c1, g.from) ? g.c2 : g.c1) : (same(g.c2, g.p) ? g.c1 : g.c2)) : atStart ? g.p : g.from;
      const u = unit(sub(p, toward));
      const room = len(sub(p, toward)) * (g.type === 'C' ? 3 : 0.9);
      const back = Math.min(room, shorten + (k ? tipBack(k, st.lw) : 0));
      const tipAt = sub(p, mul(u, Math.min(room, shorten)));
      const moved = sub(p, mul(u, back));
      if (atStart) {
        g.from = moved;
        s.start = moved;
        if (g.type === 'C') g.c1 = sub(g.c1, mul(u, back));
      } else {
        g.p = moved;
        if (g.type === 'C') g.c2 = sub(g.c2, mul(u, back));
      }
      if (k) {
        const shape = tipShape(k, tipAt, u, st.lw);
        out.push({ ...shape, points: [tipAt, sub(tipAt, mul(u, 3 + 4.5 * st.lw))] });
      }
    };
    end(last, false, k1, st.shorten[1]);
    end(first, true, k0, st.shorten[0]);
    return out;
  }

  // ---- statements

  /** The statements of s[a, b) in state `st`, with the variables `vars` (\foreach's, \pgfmathsetmacro's). */
  block(s, a, b, st, vars, depth) {
    if (depth > MAX_NEST) { this.unsupported++; return; }
    let i = a;
    while (i < b && !this.stop) {
      while (i < b && /[\s;]/.test(s[i])) i++;
      if (i >= b) break;
      const c = s[i];
      if (c === '{') {
        const q = closing(s, i, b);
        const end = q < 0 ? b : q;
        this.block(s, i + 1, end, fork(st), new Map(vars), depth + 1);
        i = end + 1;
        continue;
      }
      if (c === '}') { i++; continue; }
      if (c !== '\\') {
        // (text that is no statement)
        const e = statementEnd(s, i, b);
        this.unsupported++;
        i = e + 1;
        continue;
      }
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i, i + 40));
      const name = m ? m[1] : '';
      const after = i + 1 + name.length;
      switch (name) {
        case 'draw': case 'path': case 'fill': case 'filldraw': case 'shade': case 'shadedraw': case 'clip': case 'useasboundingbox':
        case 'node': case 'coordinate': {
          const e = statementEnd(s, after, b);
          const text = subst(s.slice(after, e), vars);
          this.work += text.length;
          if (this.work > MAX_WORK) { this.stop = true; this.truncated = true; break; }
          const pst = fork(st);
          if (name === 'draw' || name === 'filldraw' || name === 'shadedraw') pst.draw = true;
          if (name === 'fill' || name === 'filldraw' || name === 'shade' || name === 'shadedraw') pst.fill = true;
          if (name === 'clip' || name === 'useasboundingbox') { pst.draw = false; pst.fill = false; }
          const body = name === 'node' ? `node${text}` : name === 'coordinate' ? `coordinate${text}` : text;
          try {
            new PathReader(this, body, pst).read();
          } catch (e) {
            if (!(e instanceof Abort)) throw e;
            this.unsupported++;
          }
          i = e + 1;
          break;
        }
        case 'foreach': i = this.foreach(s, after, b, st, vars, depth); break;
        case 'begin': {
          const env = /^\s*\{([^{}]*)\}/.exec(s.slice(after, after + 60));
          if (!env) { i = after; this.unsupported++; break; }
          const inner = after + env[0].length;
          const end = envEnd(s, inner, b, env[1]);
          if (env[1] !== 'scope' && env[1] !== 'pgfonlayer' && env[1] !== 'pgfinterruptboundingbox') {
            this.unsupported++;
            i = end.after;
            break;
          }
          const sst = fork(st);
          let k = inner;
          while (k < end.end && /\s/.test(s[k])) k++;
          if (env[1] === 'pgfonlayer' && s[k] === '{') k = Math.max(k, closing(s, k, end.end) + 1);
          if (s[k] === '[') {
            const q = closing(s, k, end.end);
            if (q > 0) {
              this.options(sst, subst(s.slice(k + 1, q), vars));
              k = q + 1;
            }
          }
          this.block(s, k, end.end, sst, new Map(vars), depth + 1);
          i = end.after;
          break;
        }
        case 'end': {
          const env = /^\s*\{[^{}]*\}/.exec(s.slice(after, after + 60));
          i = after + (env ? env[0].length : 0);
          break;
        }
        case 'tikzset': {
          let k = after;
          while (k < b && /\s/.test(s[k])) k++;
          const q = s[k] === '{' ? closing(s, k, b) : -1;
          if (q < 0) { i = statementEnd(s, after, b) + 1; this.unsupported++; break; }
          this.options(st, subst(s.slice(k + 1, q), vars));
          i = q + 1;
          break;
        }
        case 'tikzstyle': {
          const r = /^\s*\{([^{}]*)\}\s*(\+?)=\s*\[/.exec(s.slice(after, after + 200));
          if (!r) { i = statementEnd(s, after, b) + 1; this.unsupported++; break; }
          const open = after + r[0].length - 1;
          const q = closing(s, open, b);
          if (q < 0) { i = b; break; }
          const body = s.slice(open + 1, q);
          this.options(st, `${r[1].trim()}/.${r[2] ? 'append style' : 'style'}={${body}}`);
          i = q + 1;
          break;
        }
        case 'pgfmathsetmacro': case 'pgfmathtruncatemacro': case 'pgfmathparse': case 'def': case 'edef': case 'newcommand': case 'renewcommand': {
          i = this.macro(name, s, after, b, vars);
          break;
        }
        case 'usetikzlibrary': case 'tikzstyle@': case 'pgfdeclarelayer': case 'pgfsetlayers': case 'small': case 'footnotesize': case 'scriptsize':
        case 'tiny': case 'large': case 'normalsize': case 'centering': case 'relax': case 'makeatletter': case 'makeatother': {
          let k = after;
          while (k < b && /\s/.test(s[k])) k++;
          if (s[k] === '{' && (name === 'usetikzlibrary' || name === 'pgfdeclarelayer' || name === 'pgfsetlayers')) k = Math.max(k, closing(s, k, b) + 1);
          i = k;
          break;
        }
        default: {
          // \matrix, \pic, \graph, \datavisualization, a macro of the document's …: not drawn
          this.unsupported++;
          i = statementEnd(s, after, b) + 1;
        }
      }
    }
  }

  macro(name, s, after, b, vars) {
    let k = after;
    while (k < b && /\s/.test(s[k])) k++;
    let target = null;
    if (s[k] === '{') {
      const q = closing(s, k, b);
      if (q < 0) return b;
      target = s.slice(k + 1, q).trim();
      k = q + 1;
    } else if (s[k] === '\\') {
      const m = /^\\[A-Za-z]+/.exec(s.slice(k, k + 60));
      if (!m) return statementEnd(s, after, b) + 1;
      target = m[0];
      k += m[0].length;
    }
    while (k < b && /\s/.test(s[k])) k++;
    // (\def's parameters are not read: such a macro is left alone)
    if (name === 'newcommand' || name === 'renewcommand') {
      if (s[k] === '[') return statementEnd(s, after, b) + 1;
    }
    if (s[k] !== '{' || !target || !/^\\[A-Za-z]+$/.test(target)) {
      if (name !== 'pgfmathparse') this.unsupported++;
      return s[k] === '{' ? closing(s, k, b) + 1 || b : statementEnd(s, after, b) + 1;
    }
    const q = closing(s, k, b);
    if (q < 0) return b;
    const body = subst(s.slice(k + 1, q), vars);
    const key = target.slice(1);
    if (name === 'pgfmathsetmacro' || name === 'pgfmathtruncatemacro') {
      const v = evalExpr(body);
      if (v) vars.set(key, fmt(name === 'pgfmathtruncatemacro' ? Math.trunc(v.v) : v.unit ? v.v : v.v));
    } else vars.set(key, body);
    return q + 1;
  }

  /** \foreach \x [count=\i] in {list} body: its rounds. Returns where reading goes on. */
  foreach(s, after, b, st, vars, depth) {
    const head = /^\s*((?:\\[A-Za-z]+\s*\/?\s*)+)\s*(\[[^\]]*\])?\s*in\s*/.exec(s.slice(after, after + 400));
    if (!head) { this.unsupported++; return statementEnd(s, after, b) + 1; }
    const names = head[1].split('/').map((x) => x.trim().slice(1));
    const opts = head[2] ?? '';
    let k = after + head[0].length;
    let listText;
    if (s[k] === '{') {
      const q = closing(s, k, b);
      if (q < 0) { this.unsupported++; return b; }
      listText = s.slice(k + 1, q);
      k = q + 1;
    } else if (s[k] === '\\') {
      const m = /^\\[A-Za-z]+/.exec(s.slice(k, k + 60));
      if (!m) { this.unsupported++; return statementEnd(s, after, b) + 1; }
      listText = subst(m[0], vars);
      k += m[0].length;
    } else { this.unsupported++; return statementEnd(s, after, b) + 1; }
    // the body: a group, a statement, or another \foreach
    while (k < b && /\s/.test(s[k])) k++;
    const bodyAt = k;
    const bodyEnd = foreachBodyEnd(s, k, b);
    const items = expandList(subst(listText, vars), MAX_ROUNDS);
    const count = /count\s*=\s*\\([A-Za-z]+)(?:\s+from\s+(-?\d+))?/.exec(opts);
    const evaluate = /evaluate\s*=\s*\\([A-Za-z]+)\s+as\s+\\([A-Za-z]+)\s+using\s+([^,\]]+)/.exec(opts);
    let n = count?.[2] ? parseInt(count[2], 10) : 1;
    for (const item of items) {
      if (this.stop) break;
      if (++this.rounds > MAX_ALL_ROUNDS) { this.stop = true; this.truncated = true; break; }
      const v = new Map(vars);
      const values = splitTop(item, '/').map((x) => unbrace(x));
      names.forEach((name, j) => v.set(name, values[Math.min(j, values.length - 1)]));
      if (count) v.set(count[1], String(n++));
      if (evaluate) {
        const r = evalExpr(subst(evaluate[3], v));
        if (r) v.set(evaluate[2], fmt(r.v));
      }
      if (s[bodyAt] === '{') this.block(s, bodyAt + 1, Math.max(bodyAt + 1, bodyEnd - 1), fork(st), v, depth + 1);
      else this.block(s, bodyAt, bodyEnd, fork(st), v, depth + 1);
    }
    return bodyEnd;
  }

  // ---- the SVG

  svg(opts) {
    if (!Number.isFinite(this.box[0])) return null;
    const pad = 2;
    const [x0, y0, x1, y1] = this.box;
    const w = x1 - x0 + 2 * pad;
    const h = y1 - y0 + 2 * pad;
    if (!(w > 0 && h > 0) || w > 1e6 || h > 1e6) return null;
    const scale = opts.scale > 0 && opts.scale < 20 ? opts.scale : 1;
    const out = [];
    for (const it of this.items) out.push(this.element(it));
    const width = opts.width && /^\d+(?:\.\d+)?(?:%|em)$/.test(opts.width) ? ` data-jb-width="${opts.width}"` : '';
    const label = this.unsupported ? `TikZ picture (partly drawn: ${this.unsupported} part${this.unsupported === 1 ? '' : 's'} not read here)` : 'TikZ picture';
    return `<svg class="ltx-tikz${opts.inline ? ' ltx-tikz-inline' : ''}" viewbox="${fmt(x0 - pad)} ${fmt(-y1 - pad)} ${fmt(w)} ${fmt(h)}" width="${fmt((w / FS) * scale)}em" height="${fmt((h / FS) * scale)}em"${width} role="img" aria-label="${escapeHtml(label)}">${out.join('')}</svg>`;
  }

  element(it) {
    if (it.kind === 'path') return pathSvg(it);
    if (it.kind === 'shape') return shapeSvg(it);
    return textSvg(it.n, it.colour);
  }
}

class Abort extends Error {}

const OPPOSITE = { north: 'south', south: 'north', east: 'west', west: 'east' };
const stripParens = (t) => {
  const x = t.trim();
  return x[0] === '(' && closing(x, 0) === x.length - 1 ? x.slice(1, -1) : x;
};
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const rotateVec = (v, a) => {
  const c = Math.cos(a * DEG);
  const s = Math.sin(a * DEG);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
};

/** The compass anchor facing direction `a` (degrees): east, north east, north …; within 3° of an axis, the axis. */
function compass(a) {
  const d = ((a % 360) + 360) % 360;
  const near = (x) => Math.abs(d - x) < 3 || Math.abs(d - x - 360) < 3 || Math.abs(d - x + 360) < 3;
  if (near(0)) return 'east';
  if (near(90)) return 'north';
  if (near(180)) return 'west';
  if (near(270)) return 'south';
  return d < 90 ? 'north east' : d < 180 ? 'north west' : d < 270 ? 'south west' : 'south east';
}

const ANCHORS = {
  center: [0, 0], centre: [0, 0], mid: [0, 0], base: [0, 0], text: [0, 0], north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0],
  'north east': [1, 1], 'north west': [-1, 1], 'south east': [1, -1], 'south west': [-1, -1], 'mid east': [1, 0], 'mid west': [-1, 0],
  'base east': [1, 0], 'base west': [-1, 0], 'text east': [1, 0], 'text west': [-1, 0],
};

/** Where a node's anchor is (a name, or an angle: on its border), from its centre; null if none. */
function anchorVec(n, name) {
  const t = name.trim();
  if (Object.hasOwn(ANCHORS, t)) {
    const [dx, dy] = ANCHORS[t];
    if (!dx && !dy) return [0, 0];
    if (n.shape === 'circle' || n.shape === 'ellipse') return border(n, angleOf([dx, dy]), true);
    return [(dx * n.w) / 2 + dx * outerSep(n), (dy * n.h) / 2 + dy * outerSep(n)];
  }
  const a = /^-?\d+(?:\.\d+)?$/.test(t) ? parseFloat(t) : null;
  return a === null ? null : border(n, a, true);
}

const outerSep = (n) => n.lw / 2;

/** The point of a node's border in direction `a` (degrees): absolute, or from its centre (`rel`). */
function border(n, a, rel = false) {
  const [c, s] = dir(a);
  let k = 0;
  if (n.shape === 'circle') k = n.r;
  else if (n.shape === 'ellipse') k = 1 / Math.sqrt((c / n.rx) ** 2 + (s / n.ry) ** 2);
  else if (n.shape !== 'coordinate') {
    const hw = n.w / 2;
    const hh = n.h / 2;
    k = Math.min(Math.abs(c) > 1e-9 ? hw / Math.abs(c) : Infinity, Math.abs(s) > 1e-9 ? hh / Math.abs(s) : Infinity);
  }
  if (n.shape !== 'coordinate') k += outerSep(n);
  const v = [c * k, s * k];
  return rel ? v : add([n.x, n.y], v);
}

/** The point of a node's border toward `p` (its centre if p is it). */
function borderToward(n, p) {
  const v = sub(p, [n.x, n.y]);
  if (len(v) < 1e-9) return [n.x, n.y];
  return border(n, angleOf(v));
}

/** Where a statement ends: its `;` (no bracket open), or before the next statement if it has none. */
function statementEnd(s, i, b) {
  let depth = 0;
  for (let k = i; k < b; k++) {
    const c = s[k];
    if (c === '\\') {
      if (depth === 0 && k > i && /^\\(?:draw|path|fill|filldraw|node|coordinate|begin|end|matrix|tikzset)(?![A-Za-z])/.test(s.slice(k, k + 12))) return k - 1;
      k++;
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') {
      if (depth === 0) return k - 1;
      depth--;
    } else if (c === ';' && depth === 0) return k;
  }
  return b;
}

/** The \end{name} of the \begin{name} whose body starts at i: {end, after}. */
function envEnd(s, i, b, name) {
  const re = new RegExp(`\\\\(begin|end)\\s*\\{${name.replace(/[^\w ]/g, (c) => `\\${c}`)}\\}`, 'g');
  re.lastIndex = i;
  let depth = 1;
  for (let m; (m = re.exec(s)) && m.index < b;) {
    if (m[1] === 'begin') depth++;
    else if (--depth === 0) return { end: m.index, after: re.lastIndex };
  }
  return { end: b, after: b };
}

/** Where a \foreach's body starting at k ends (after it). */
function foreachBodyEnd(s, k, b) {
  if (s[k] === '{') {
    const q = closing(s, k, b);
    return q < 0 ? b : q + 1;
  }
  if (s.startsWith('\\foreach', k)) {
    const head = /^\\foreach\s*(?:\\[A-Za-z]+\s*\/?\s*)+\s*(?:\[[^\]]*\])?\s*in\s*/.exec(s.slice(k, k + 400));
    if (!head) return statementEnd(s, k + 8, b) + 1;
    let j = k + head[0].length;
    if (s[j] === '{') {
      const q = closing(s, j, b);
      if (q < 0) return b;
      j = q + 1;
    } else {
      const m = /^\\[A-Za-z]+/.exec(s.slice(j, j + 60));
      j += m ? m[0].length : 0;
    }
    while (j < b && /\s/.test(s[j])) j++;
    return foreachBodyEnd(s, j, b);
  }
  const m = /^\\[A-Za-z]+/.exec(s.slice(k, k + 40));
  return Math.min(b, statementEnd(s, k + (m ? m[0].length : 0), b) + 1);
}

/** \foreach's list: items, with `…` ranges (1,...,5; 0,2,...,10; a,...,e) expanded; at most `cap`. */
function expandList(text, cap) {
  const parts = splitTop(text).map((x) => x.trim()).filter((x, k, all) => x !== '' || k < all.length - 1);
  const out = [];
  for (let k = 0; k < parts.length && out.length < cap; k++) {
    const p = parts[k];
    if (p !== '...' && p !== '\\ldots') { out.push(p); continue; }
    const a = out[out.length - 1];
    const z = parts[k + 1];
    if (a === undefined || z === undefined) continue;
    const na = Number(a);
    const nz = Number(z);
    if (Number.isFinite(na) && Number.isFinite(nz)) {
      const prev = out.length > 1 ? Number(out[out.length - 2]) : NaN;
      let step = Number.isFinite(prev) && out.length > 1 ? na - prev : nz >= na ? 1 : -1;
      if (!step || Math.sign(step) !== Math.sign(nz - na || step)) step = nz >= na ? 1 : -1;
      for (let x = na + step, n = 0; (step > 0 ? x <= nz + 1e-9 : x >= nz - 1e-9) && out.length < cap && n < cap; x += step, n++) {
        out.push(fmt(x));
      }
      if (out[out.length - 1] === fmt(nz)) k++;
      continue;
    }
    if (a.length === 1 && z.length === 1) {
      const step = z >= a ? 1 : -1;
      for (let c = a.charCodeAt(0) + step; (step > 0 ? c <= z.charCodeAt(0) : c >= z.charCodeAt(0)) && out.length < cap; c += step) out.push(String.fromCharCode(c));
      k++;
    }
  }
  return out.slice(0, cap);
}

/** The variables of `vars` put in for their \names. */
function subst(text, vars) {
  if (!vars.size) return text;
  return text.replace(/\\([A-Za-z]+)/g, (m, n) => (vars.has(n) ? vars.get(n) : m));
}

// ---------------------------------------------------------------- reading a path

class PathReader {
  constructor(pic, s, st) {
    this.pic = pic;
    this.s = s;
    this.i = 0;
    this.st = st;
    this.subs = [];
    this.cur = null; // {p, node}
    this.base = null; // the point + coordinates are relative to
    this.last = null; // the last segment (nodes with pos= go on it)
    this.later = []; // nodes and edges, drawn after the path
  }

  ws() {
    const s = this.s;
    while (this.i < s.length && /\s/.test(s[this.i])) this.i++;
  }

  word() {
    const m = /^[A-Za-z]+/.exec(this.s.slice(this.i, this.i + 30));
    return m ? m[0] : '';
  }

  /** The bracket at i, its inside (and i past it); throws if it never closes. */
  group() {
    const q = closing(this.s, this.i);
    if (q < 0) throw new Abort();
    const t = this.s.slice(this.i + 1, q);
    this.i = q + 1;
    return t;
  }

  read() {
    const s = this.s;
    const mark = this.pic.items.length;
    // (a path's own options: before anything)
    this.ws();
    while (s[this.i] === '[') {
      this.pic.options(this.st, this.group());
      this.ws();
    }
    const pathSt = this.st;
    let guard = 0;
    while (this.i < s.length && !this.pic.stop) {
      if (++guard > 20000) break;
      this.ws();
      if (this.i >= s.length) break;
      const c = s[this.i];
      if (c === '[') { this.pic.options(this.st, this.group()); continue; }
      if (c === '(' || (c === '+' && (s[this.i + 1] === '(' || (s[this.i + 1] === '+' && s[this.i + 2] === '(')))) {
        const p = this.point();
        if (!p) { this.cur = null; this.pic.unsupported++; continue; }
        this.cur = p;
        continue;
      }
      if (s.startsWith('--', this.i)) { this.i += 2; this.op('line'); continue; }
      if (s.startsWith('-|', this.i)) { this.i += 2; this.op('hv'); continue; }
      if (s.startsWith('|-', this.i)) { this.i += 2; this.op('vh'); continue; }
      if (s.startsWith('..', this.i)) { this.i += 2; this.controls(); continue; }
      if (c === '{') { this.group(); this.pic.unsupported++; continue; }
      const w = this.word();
      if (!w) throw new Abort();
      this.i += w.length;
      switch (w) {
        case 'node': {
          const d = this.nodeDesc();
          const st = this.st;
          const where = this.lastSeg ?? { point: this.cur?.p ?? null };
          if (this.lastSeg && (st.pos !== null || d.opts.some((o) => /\b(?:pos|midway|near start|near end|very near start|very near end|at start|at end)\b/.test(o)))) {
            this.later.push(() => this.pic.node(d, st, where));
          } else {
            // (there now, for what follows to name)
            this.pic.node(d, st, { point: this.cur?.p ?? null });
          }
          break;
        }
        case 'coordinate': {
          const d = this.nodeDesc(true);
          d.opts.unshift('shape=coordinate');
          const at = this.cur?.p ?? null;
          this.pic.node(d, this.st, { point: at });
          break;
        }
        case 'to': this.op('to'); break;
        case 'edge': this.op('edge'); break;
        case 'cycle': this.close(); break;
        case 'circle': case 'ellipse': this.circle(w); break;
        case 'rectangle': this.rectangle(); break;
        case 'arc': this.arc(); break;
        case 'grid': this.grid(); break;
        case 'sin': case 'cos': case 'parabola': this.op('line', w); break;
        default:
          // plot, let, pic, child, foreach, decorate, svg …
          throw new Abort();
      }
    }
    // the path first, then its nodes and edges over it
    for (const f of this.later) f();
    const added = this.pic.items.splice(mark);
    this.pic.pathItem(this.subs, pathSt);
    for (const it of added) this.pic.push(it);
  }

  /** A coordinate at i: {p, node} (`node`: a node named alone, whose border lines start at); null if not one. */
  point() {
    const s = this.s;
    let rel = null;
    if (s.startsWith('++', this.i)) { rel = '++'; this.i += 2; } else if (s[this.i] === '+') { rel = '+'; this.i++; }
    if (s[this.i] !== '(') throw new Abort();
    const t = this.group();
    const info = { node: null };
    if (rel) {
      const st = { ...this.st, tf: [...this.st.tf.slice(0, 4), 0, 0] };
      const off = this.pic.coordinate(t, st);
      const from = rel === '++' ? this.cur?.p : (this.base ?? this.cur?.p);
      if (!off || !from) return null;
      const p = add(from, off);
      if (rel === '++') this.base = p;
      return { p, node: null };
    }
    if (!t.trim()) return this.cur ? { ...this.cur } : null;
    const p = this.pic.coordinate(t, this.st, info);
    if (!p) return null;
    this.base = p;
    return { p, node: info.node };
  }

  /** node [opts] (name) at (x,y) {text}, after `node`; {opts, name, at, text}. */
  nodeDesc(isCoordinate = false) {
    const s = this.s;
    const d = { opts: [], name: null, at: null, text: null };
    for (let guard = 0; guard < 20; guard++) {
      this.ws();
      const c = s[this.i];
      if (c === '[') { d.opts.push(this.group()); continue; }
      if (c === '(') {
        if (isCoordinate && d.name !== null) break;
        d.name = this.group().trim();
        continue;
      }
      if (s.startsWith('at', this.i) && /[\s(]/.test(s[this.i + 2] ?? '')) {
        this.i += 2;
        this.ws();
        if (s[this.i] !== '(') throw new Abort();
        d.at = this.group();
        continue;
      }
      if (c === '{') { d.text = this.group(); break; }
      if (s.startsWith('foreach', this.i)) throw new Abort();
      if (isCoordinate) break;
      throw new Abort();
    }
    return d;
  }

  /** An operation to a target (--, -|, |-, to, edge), with the nodes and options before it. */
  op(kind) {
    const s = this.s;
    const nodes = [];
    let st = this.st;
    if (kind === 'to') st = fork(this.st);
    if (kind === 'edge') {
      st = fork(this.st);
      st.bend = null;
      st.loop = false;
      this.pic.options(st, st.styles['every edge']);
    }
    let cycle = false;
    for (let guard = 0; guard < 40; guard++) {
      this.ws();
      if (s[this.i] === '[') {
        const o = this.group();
        if (kind === 'to' || kind === 'edge') this.pic.options(st, o);
        continue;
      }
      const w = this.word();
      if (w === 'node') { this.i += 4; nodes.push(this.nodeDesc()); continue; }
      if (w === 'coordinate') { this.i += 10; this.nodeDesc(true); continue; }
      if (w === 'cycle') { this.i += 5; cycle = true; }
      break;
    }
    const from = this.cur;
    let to;
    if (cycle) {
      const sp = this.subs[this.subs.length - 1];
      to = sp ? { p: sp.start, node: null } : null;
    } else {
      this.ws();
      if (s[this.i] !== '(' && s[this.i] !== '+') throw new Abort();
      to = this.point();
    }
    if (!from || !to) {
      this.pic.unsupported++;
      if (to && kind !== 'edge') this.cur = to;
      return;
    }
    const seg = kind === 'to' || kind === 'edge' ? curve(from, to, st) : kind === 'line' ? line(from, to) : corner(from, to, kind);
    if (!seg) { if (kind !== 'edge') this.cur = to; return; }
    // (nodes go where the segment is before arrow tips shorten it)
    const placeNodes = (sg, nst) => {
      const geo = { ...sg };
      for (const d of nodes) this.later.push(() => this.pic.node(d, nst, { seg: geo, t: 0.5 }));
    };
    if (kind === 'edge') {
      const subs = [{ start: seg.from, segs: [seg], closed: false }];
      this.later.push(() => this.pic.pathItem(subs, st));
      placeNodes(seg, st);
      return;
    }
    this.append(seg);
    if (cycle) this.subs[this.subs.length - 1].closed = true;
    placeNodes(seg, st);
    this.lastSeg = { seg: { ...seg }, t: 1 };
    this.cur = to;
  }

  append(seg) {
    const sp = this.subs[this.subs.length - 1];
    if (sp && !sp.closed && sp.segs.length && same(sp.segs[sp.segs.length - 1].p, seg.from)) sp.segs.push(seg);
    else this.subs.push({ start: seg.from, segs: [seg], closed: false });
  }

  close() {
    const sp = this.subs[this.subs.length - 1];
    if (!sp) return;
    const lastP = sp.segs.length ? sp.segs[sp.segs.length - 1].p : sp.start;
    if (!same(lastP, sp.start)) sp.segs.push({ type: 'L', from: lastP, p: sp.start });
    sp.closed = true;
    this.cur = { p: sp.start, node: null };
  }

  controls() {
    const s = this.s;
    this.ws();
    if (!s.startsWith('controls', this.i)) throw new Abort();
    this.i += 8;
    this.ws();
    const raw1 = this.rawPoint();
    this.ws();
    let raw2 = raw1;
    if (s.startsWith('and', this.i)) {
      this.i += 3;
      this.ws();
      raw2 = this.rawPoint();
      this.ws();
    }
    if (!s.startsWith('..', this.i)) throw new Abort();
    this.i += 2;
    this.ws();
    const from = this.cur;
    const to = this.point();
    if (!from || !to) { this.pic.unsupported++; return; }
    const ctl = (r, rel) => {
      if (r.rel) {
        const off = this.pic.coordinate(r.t, { ...this.st, tf: [...this.st.tf.slice(0, 4), 0, 0] });
        return off ? add(rel, off) : null;
      }
      const info = { node: null };
      return this.pic.coordinate(r.t, this.st, info);
    };
    const c1 = ctl(raw1, from.p);
    const c2 = raw2 === raw1 ? c1 : ctl(raw2, to.p);
    if (!c1 || !c2) { this.pic.unsupported++; this.cur = to; return; }
    const p0 = from.node ? borderToward(from.node, c1) : from.p;
    const p1 = to.node ? borderToward(to.node, c2) : to.p;
    const seg = { type: 'C', from: p0, c1, c2, p: p1 };
    this.append(seg);
    this.lastSeg = { seg, t: 1 };
    this.cur = to;
  }

  rawPoint() {
    const s = this.s;
    let rel = false;
    if (s.startsWith('++', this.i)) { rel = true; this.i += 2; } else if (s[this.i] === '+') { rel = true; this.i++; }
    if (s[this.i] !== '(') throw new Abort();
    return { rel, t: this.group() };
  }

  circle(w) {
    const s = this.s;
    const st = clone(this.st);
    this.ws();
    if (s[this.i] === '[') { this.pic.options(st, this.group()); this.ws(); }
    let rx = st.xRadius ?? st.radius;
    let ry = st.yRadius ?? st.radius;
    if (s[this.i] === '(') {
      const t = this.group();
      const parts = t.split(/\s+and\s+/);
      rx = evalExpr(parts[0], st.fs);
      ry = parts.length > 1 ? evalExpr(parts[1], st.fs) : rx;
    }
    if (!this.cur || !rx || !ry) { this.pic.unsupported++; return; }
    const ax = linear(st.tf, rx.unit ? [rx.v, 0] : mul(st.xv, rx.v));
    const ay = linear(st.tf, ry.unit ? [0, ry.v] : mul(st.yv, ry.v));
    const c = this.cur.p;
    const segs = [];
    let from = add(c, ax);
    for (const [c1, c2, p] of arcPieces(c, ax, ay, 0, 360)) {
      segs.push({ type: 'C', from, c1, c2, p });
      from = p;
    }
    this.subs.push({ start: add(c, ax), segs, closed: true });
    void w;
    this.lastSeg = null;
  }

  rectangle() {
    this.ws();
    const from = this.cur;
    const to = this.point();
    if (!from || !to) { this.pic.unsupported++; return; }
    const a = from.p;
    const b = to.p;
    const pts = [a, [b[0], a[1]], b, [a[0], b[1]], a];
    const segs = [];
    for (let k = 1; k < pts.length; k++) segs.push({ type: 'L', from: pts[k - 1], p: pts[k] });
    this.subs.push({ start: a, segs, closed: true });
    this.cur = to;
  }

  arc() {
    const s = this.s;
    const st = clone(this.st);
    this.ws();
    if (s[this.i] === '[') { this.pic.options(st, this.group()); this.ws(); }
    let a = st.startAngle;
    let b = st.endAngle;
    let rx = st.xRadius ?? st.radius;
    let ry = st.yRadius ?? st.radius;
    if (s[this.i] === '(') {
      const parts = splitTop(this.group(), ':');
      if (parts.length !== 3) { this.pic.unsupported++; return; }
      a = num(parts[0]);
      b = num(parts[1]);
      const rs = parts[2].split(/\s+and\s+/);
      rx = evalExpr(rs[0], st.fs);
      ry = rs.length > 1 ? evalExpr(rs[1], st.fs) : rx;
    }
    if (b === null && a !== null && st.deltaAngle !== null) b = a + st.deltaAngle;
    if (a === null && b !== null && st.deltaAngle !== null) a = b - st.deltaAngle;
    if (!this.cur || a === null || b === null || !rx || !ry || Math.abs(b - a) > 3600) { this.pic.unsupported++; return; }
    const ax = linear(st.tf, rx.unit ? [rx.v, 0] : mul(st.xv, rx.v));
    const ay = linear(st.tf, ry.unit ? [0, ry.v] : mul(st.yv, ry.v));
    const start = this.cur.p;
    const c = sub(start, add(mul(ax, Math.cos(a * DEG)), mul(ay, Math.sin(a * DEG))));
    let from = start;
    for (const [c1, c2, p] of arcPieces(c, ax, ay, a, b)) {
      const seg = { type: 'C', from, c1, c2, p };
      this.append(seg);
      from = p;
    }
    this.cur = { p: from, node: null };
  }

  grid() {
    const s = this.s;
    const st = clone(this.st);
    this.ws();
    if (s[this.i] === '[') { this.pic.options(st, this.group()); this.ws(); }
    const from = this.cur;
    const to = this.point();
    if (!from || !to) { this.pic.unsupported++; return; }
    const [sx, sy] = [Math.abs(linear(st.tf, [st.step[0], 0])[0]) || st.step[0], Math.abs(linear(st.tf, [0, st.step[1]])[1]) || st.step[1]];
    const o = apply(st.tf, [0, 0]);
    const x0 = Math.min(from.p[0], to.p[0]);
    const x1 = Math.max(from.p[0], to.p[0]);
    const y0 = Math.min(from.p[1], to.p[1]);
    const y1 = Math.max(from.p[1], to.p[1]);
    if (sx > 0.01 && (x1 - x0) / sx < MAX_GRID) {
      for (let x = o[0] + Math.ceil((x0 - o[0]) / sx - 1e-6) * sx; x <= x1 + 1e-6; x += sx) {
        this.subs.push({ start: [x, y0], segs: [{ type: 'L', from: [x, y0], p: [x, y1] }], closed: false });
      }
    }
    if (sy > 0.01 && (y1 - y0) / sy < MAX_GRID) {
      for (let y = o[1] + Math.ceil((y0 - o[1]) / sy - 1e-6) * sy; y <= y1 + 1e-6; y += sy) {
        this.subs.push({ start: [x0, y], segs: [{ type: 'L', from: [x0, y], p: [x1, y] }], closed: false });
      }
    }
    this.cur = to;
  }
}

/** A straight line between two points, from border to border where they are nodes. */
function line(from, to) {
  const a = from.node ? borderToward(from.node, to.node ? [to.node.x, to.node.y] : to.p) : from.p;
  const b = to.node ? borderToward(to.node, from.node ? [from.node.x, from.node.y] : from.p) : to.p;
  if (same(a, b) && from.node && from.node === to.node) return null;
  return { type: 'L', from: a, p: b };
}

/** -| or |-: two lines, by the corner. */
function corner(from, to, kind) {
  const c = kind === 'hv' ? [to.p[0], from.p[1]] : [from.p[0], to.p[1]];
  const a = from.node ? borderToward(from.node, c) : from.p;
  const b = to.node ? borderToward(to.node, c) : to.p;
  return { type: 'L', from: a, p: b, corner: c, two: true };
}

/** `to` and `edge`: a line, or a curve as in/out, bend or loop say (TikZ's to path's curve: control points 0.3915 × looseness × the distance away). */
function curve(from, to, st) {
  const fromC = from.node ? [from.node.x, from.node.y] : from.p;
  const toC = to.node ? [to.node.x, to.node.y] : to.p;
  const selfLoop = st.loop || (from.node && from.node === to.node) || same(fromC, toC);
  if (selfLoop) {
    if (!from.node && same(fromC, toC) && st.out === null) return null;
    const out = st.out ?? 105;
    const inn = st.in ?? 75;
    const a = from.node ? border(from.node, out) : from.p;
    const b = to.node ? border(to.node, inn) : to.p;
    const d = len(sub(b, a));
    const lo = st.outLooseness ?? st.looseness;
    const li = st.inLooseness ?? st.looseness;
    const min = st.minDistance ?? 0;
    const L1 = Math.max(min, 0.3915 * lo * d);
    const L2 = Math.max(min, 0.3915 * li * d);
    return { type: 'C', from: a, c1: add(a, mul(dir(out), L1)), c2: add(b, mul(dir(inn), L2)), p: b };
  }
  if (st.bend === null && st.out === null && st.in === null) return line(from, to);
  const ab = angleOf(sub(toC, fromC));
  let out;
  let inn;
  if (st.bend !== null) {
    out = ab + st.bend;
    inn = ab + 180 - st.bend;
  } else if (st.relative) {
    out = ab + (st.out ?? 0);
    inn = ab + (st.in ?? 180);
  } else {
    out = st.out ?? ab;
    inn = st.in ?? ab + 180;
  }
  const a = from.node ? border(from.node, out) : from.p;
  const b = to.node ? border(to.node, inn) : to.p;
  const d = len(sub(b, a));
  const lo = st.outLooseness ?? st.looseness;
  const li = st.inLooseness ?? st.looseness;
  const min = st.minDistance ?? 0;
  return { type: 'C', from: a, c1: add(a, mul(dir(out), Math.max(min, 0.3915 * lo * d))), c2: add(b, mul(dir(inn), Math.max(min, 0.3915 * li * d))), p: b };
}

// ---------------------------------------------------------------- the SVG's elements

const P = (p) => `${fmt(p[0])} ${fmt(-p[1])}`;

/** Attributes painting `prop` (stroke or fill) with `paint` at `opacity`; classes go to `cls`. */
function paintAttrs(prop, paint, opacity, cls) {
  if (!paint) return ` ${prop}="none"`;
  let a = '';
  if (paint.cls) cls.push(`ltx-tk-${prop === 'stroke' ? 's' : 'f'}-${paint.cls}`);
  else a += ` ${prop}="${paint.value}"`;
  const o = paint.a * opacity;
  if (o < 0.999) a += ` ${prop}-opacity="${fmt(Math.max(0, o))}"`;
  return a;
}

const classAttr = (cls) => (cls.length ? ` class="${cls.join(' ')}"` : '');

function lineAttrs(st, cls) {
  let a = ` stroke-width="${fmt(st.lw)}"`;
  if (st.dash) a += ` stroke-dasharray="${st.dash.map(fmt).join(' ')}"`;
  void cls;
  return a;
}

function subsD(subs) {
  let d = '';
  for (const s of subs) {
    d += `M${P(s.start)}`;
    for (const g of s.segs) {
      if (g.type === 'C') d += `C${P(g.c1)} ${P(g.c2)} ${P(g.p)}`;
      else if (g.corner) d += `L${P(g.corner)}L${P(g.p)}`;
      else d += `L${P(g.p)}`;
    }
    if (s.closed) d += 'Z';
  }
  return d;
}

function pathSvg(it) {
  const { st, stroke, fill } = it;
  const d = subsD(it.subs);
  let out = '';
  // (a colour mixed with white is translucent: over the page's background, as on paper)
  if (fill && fill.a < 0.999) out += `<path d="${d}" class="ltx-tk-f-paper" stroke="none"/>`;
  const cls = [];
  let a = paintAttrs('fill', fill, st.fillOpacity * st.opacity, cls);
  a += paintAttrs('stroke', stroke, st.drawOpacity * st.opacity, cls);
  if (stroke) a += lineAttrs(st, cls);
  if (stroke && st.double) {
    const outer = [];
    let o = paintAttrs('stroke', stroke, st.drawOpacity * st.opacity, outer);
    o += ` stroke-width="${fmt(2 * st.lw + st.doubleDistance)}"`;
    out += `<path d="${d}"${classAttr(outer)} fill="none"${o}/>`;
    out += `<path d="${d}" class="ltx-tk-s-paper" fill="none" stroke-width="${fmt(st.doubleDistance)}"/>`;
    if (fill) out += `<path d="${d}"${classAttr(cls.filter((c) => c.startsWith('ltx-tk-f')))}${paintAttrs('fill', fill, st.fillOpacity * st.opacity, [])} stroke="none"/>`;
  } else out += `<path d="${d}"${classAttr(cls)}${a}/>`;
  for (const t of it.tips) {
    const tc = [];
    if (t.filled) out += `<path d="${t.d}"${tipPaint(stroke, st, tc, true)}/>`;
    else out += `<path d="${t.d}"${tipPaint(stroke, st, tc, false)}/>`;
  }
  return out;
}

function tipPaint(stroke, st, cls, filled) {
  const o = st.drawOpacity * st.opacity;
  let a = filled ? paintAttrs('fill', stroke, o, cls) + ' stroke="none"' : ` fill="none"${paintAttrs('stroke', stroke, o, cls)} stroke-width="${fmt(st.lw)}" stroke-linecap="round" stroke-linejoin="round"`;
  a = classAttr(cls) + a;
  return a;
}

function shapeSvg(it) {
  const { n, stroke, fill } = it;
  const st = n.st;
  const one = (inset, withFill) => {
    const cls = [];
    let a = paintAttrs('fill', withFill ? fill : null, st.fillOpacity * st.opacity, cls);
    a += paintAttrs('stroke', stroke, st.drawOpacity * st.opacity, cls);
    if (stroke) a += lineAttrs(st, cls);
    return geometry(n, inset, classAttr(cls) + a);
  };
  let out = '';
  if (fill && fill.a < 0.999) out += geometry(n, 0, ' class="ltx-tk-f-paper" stroke="none"');
  out += one(0, true);
  if ((it.accepting || st.double) && stroke) out += one(st.lw + Math.max(1.8, st.doubleDistance), false);
  return out;
}

function geometry(n, inset, attrs) {
  const c = [n.x, n.y];
  const rot = n.rotate ? ` transform="rotate(${fmt(-n.rotate)} ${P(c)})"` : '';
  if (n.shape === 'circle') return `<circle cx="${fmt(c[0])}" cy="${fmt(-c[1])}" r="${fmt(Math.max(0.1, n.r - inset))}"${attrs}/>`;
  if (n.shape === 'ellipse') return `<ellipse cx="${fmt(c[0])}" cy="${fmt(-c[1])}" rx="${fmt(Math.max(0.1, n.rx - inset))}" ry="${fmt(Math.max(0.1, n.ry - inset))}"${attrs}${rot}/>`;
  const w = Math.max(0.1, n.w - 2 * inset);
  const h = Math.max(0.1, n.h - 2 * inset);
  const r = n.st.rounded ? ` rx="${fmt(Math.min(n.st.rounded, w / 2, h / 2))}"` : '';
  return `<rect x="${fmt(c[0] - w / 2)}" y="${fmt(-c[1] - h / 2)}" width="${fmt(w)}" height="${fmt(h)}"${r}${attrs}${rot}/>`;
}

function textSvg(n, colour) {
  const st = n.st;
  const fs = n.fs;
  const lh = 1.2 * fs;
  const align = st.align ?? 'center';
  const anchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
  const x = align === 'left' ? n.x - n.tw / 2 : align === 'right' ? n.x + n.tw / 2 : n.x;
  const top = n.y + n.th / 2;
  const cls = [];
  let a = paintAttrs('fill', colour, st.textOpacity * st.opacity, cls);
  if (st.bold) a += ' font-weight="bold"';
  if (st.italic) a += ' font-style="italic"';
  const rot = n.rotate ? ` transform="rotate(${fmt(-n.rotate)} ${P([n.x, n.y])})"` : '';
  let body = '';
  n.text.lines.forEach((line, k) => {
    const base = top - 0.72 * fs - k * lh;
    let runs = '';
    let shift = 0;
    for (const r of line.runs) {
      if (!r.t) continue;
      let ra = '';
      const dy = (r.shift - shift) * fs;
      if (Math.abs(dy) > 1e-3) ra += ` dy="${fmt(dy)}"`;
      shift = r.shift;
      if (r.size !== 1) ra += ` font-size="${fmt(fs * r.size)}"`;
      if (r.it && !st.italic) ra += ' font-style="italic"';
      if (r.bf && !st.bold) ra += ' font-weight="bold"';
      if (r.tt) ra += ' font-family="monospace"';
      if (r.sc) ra += ' font-variant="small-caps"';
      runs += ra ? `<tspan${ra}>${escapeHtml(r.t)}</tspan>` : escapeHtml(r.t);
    }
    body += `<tspan x="${fmt(x)}" y="${fmt(-base)}">${runs}</tspan>`;
  });
  return `<text font-size="${fmt(fs)}" text-anchor="${anchor}"${classAttr(cls)}${a}${rot}>${body}</text>`;
}

// ---------------------------------------------------------------- the picture

/**
 * A tikzpicture's body (between its options and \end{tikzpicture}) as an SVG string, or null
 * when it draws nothing, or mostly what is not read here (the caller shows a placeholder).
 * `opts.options`: the picture's [options]; `opts.styles`: \tikzset's arguments before it (in
 * order), `opts.colours`: \definecolor's (name → {hex} or {spec}); `opts.width` a CSS width
 * (\resizebox's: n% or n em), `opts.scale` (\scalebox's), `opts.inline` (\tikz in a line).
 * @returns {{svg: string, partial: boolean, drawn: number, unsupported: number}|null}
 */
export function renderTikz(body, opts = {}) {
  const pic = picture(body, opts);
  if (!pic.drawn || pic.unsupported > pic.drawn) return null;
  const svg = pic.svg(opts);
  if (!svg) return null;
  return { svg, partial: pic.unsupported > 0 || !!pic.truncated, drawn: pic.drawn, unsupported: pic.unsupported };
}

/** The picture read: its nodes (by name) and what it draws (for renderTikz, and tests). */
function picture(body, opts = {}) {
  const pic = new Picture(opts);
  const st = rootState();
  for (const s of opts.styles ?? []) pic.options(st, String(s).slice(0, 20000));
  const top = fork(st);
  if (opts.options) pic.options(top, String(opts.options).slice(0, 20000));
  const src = cleanTikz(String(body).slice(0, MAX_SOURCE));
  pic.block(src, 0, src.length, top, new Map(), 0);
  return pic;
}

/** Comments out (a % to its line's end), and latex.js's private marks (an eaten line's end) as spaces. */
function cleanTikz(s) {
  return s.replace(/(^|[^\\])%[^\n]*/g, '$1').replace(/[-]/g, ' ');
}

/** \tikzstyle{name}=[opts] (or +=) as \tikzset's argument. */
export function tikzstyleAsSet(name, body, append = false) {
  return `${String(name).trim()}/.${append ? 'append style' : 'style'}={${body}}`;
}

// (for tests: the geometry)
export const _test = { picture, MAX_ITEMS, evalExpr, readText, compass, border, anchorVec, expandList, arrowSpec, tipKind, mixture, paintOf, closing, statementEnd };
