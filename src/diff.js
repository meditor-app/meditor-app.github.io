// Line diffs: what a commit will change before it is made (lineDiff), the changes marked in
// the source's gutter (lineHunks, through changemarks.js), and a three-way merge (merge3).

/**
 * @returns {{op: ' '|'+'|'-'|'…', line: string}[]} the changed lines with `context` lines
 *   of unchanged text around each change; '…' marks skipped unchanged lines
 */
export function lineDiff(before, after, context = 2) {
  // an empty text has no lines (not one empty line), as a new file's base has none
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  // each change's removed lines, then its added ones, between the lines both have
  const all = [];
  let i = 0;
  for (const h of lineHunks(a, b)) {
    while (i < h.o1) all.push({ op: ' ', line: a[i++] });
    for (let k = h.o1; k < h.o2; k++) all.push({ op: '-', line: a[k] });
    for (let k = h.b1; k < h.b2; k++) all.push({ op: '+', line: b[k] });
    i = h.o2;
  }
  while (i < a.length) all.push({ op: ' ', line: a[i++] });
  // keep only the neighbourhood of the changes
  const keep = new Uint8Array(all.length);
  all.forEach((d, k) => {
    if (d.op !== ' ') for (let t = Math.max(0, k - context); t <= Math.min(all.length - 1, k + context); t++) keep[t] = 1;
  });
  const out = [];
  let skipped = false;
  all.forEach((d, k) => {
    if (keep[k]) { out.push(d); skipped = false; } else if (!skipped) { out.push({ op: '…', line: '' }); skipped = true; }
  });
  return out;
}

/**
 * Where the lines `b` differ from the lines `a` (arrays of strings), in order: lines [o1, o2)
 * of `a` became [b1, b2) of `b` (o1 === o2: lines added; b1 === b2: lines removed). A shortest
 * edit (Myers' diff, O((N+M)·D): a long text with a few changes is quick) while that takes no
 * more than `budget` steps; past it, the lines each text has once are matched first (patience
 * diff, as merge3 does), and a stretch still too long to align is taken as replaced wholesale.
 */
export function lineHunks(a, b, budget = DIFF_BUDGET) {
  const ids = new Map();
  const num = (ls) => Int32Array.from(ls, (l) => {
    let n = ids.get(l);
    if (n === undefined) ids.set(l, (n = ids.size));
    return n;
  });
  return numberedHunks(num(a), num(b), budget);
}

/** lineHunks of lines given as numbers (non-negative: equal lines, equal numbers). */
export function numberedHunks(x, y, budget = DIFF_BUDGET) {
  const left = { left: budget };
  const out = hunks(x, y, left, false);
  return left.left >= 0 ? out : hunks(x, y, { left: budget }, true);
}

// ---------------------------------------------------------------- three-way merge
//
// The file changed on GitHub while the user edited it: merge3 puts both sets of changes on
// the version they were made to (diff3, as git merges). Each side's changes are found with a
// line diff against that version (Myers' O((N+M)D) algorithm, in linear space, so that a
// large file with a few changes is quick). Where only one side changed a stretch of lines,
// that change is taken; where both did the same, it is taken once; where both changed it
// differently, or changed lines next to each other (as git does, so that edits are never
// interleaved unseen), it is a conflict, written in as
//
//   <<<<<<< mine
//   (the user's lines)
//   =======
//   (GitHub's lines)
//   >>>>>>> GitHub (1a2b3c4)

/** The label of the user's side of a conflict. */
export const MINE = 'mine';
/** The label of GitHub's side of a conflict: its version (blob sha), shortened. */
export const theirsLabel = (sha) => (sha ? `GitHub (${String(sha).slice(0, 7)})` : 'GitHub');

/** The label of another device's draft in a conflict ("draft from Firefox on Android"). */
export const draftLabel = (device) => `draft from ${String(device || 'another device').replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 60) || 'another device'}`;

/** Lines with their '\n' (the last one may have none); '' has none. */
function splitLines(t) {
  const out = [];
  let p = 0;
  while (p < t.length) {
    const q = t.indexOf('\n', p);
    if (q < 0) { out.push(t.slice(p)); break; }
    out.push(t.slice(p, q + 1));
    p = q + 1;
  }
  return out;
}

// Past this much work (well under a second) a stretch is no longer aligned line by line but
// taken as replaced wholesale: still a correct merge, only with a coarser change (or conflict).
const DIFF_BUDGET = 2e7;

/**
 * The lines `a` and `b` (numbers, one per distinct line) have in common, pushed to `pairs`
 * as index pairs in order: Myers' diff, which finds the middle snake from both ends.
 */
function myers(a, b, pairs, budget, patience = true) {
  const rec = (a0, a1, b0, b1) => {
    // the common start and end are matched outright
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) pairs.push(a0++, b0++);
    let tail = 0;
    while (a1 - tail > a0 && b1 - tail > b0 && a[a1 - 1 - tail] === b[b1 - 1 - tail]) tail++;
    a1 -= tail;
    b1 -= tail;
    const N = a1 - a0;
    const M = b1 - b0;
    if (N && M) {
      const s = middleSnake(a, a0, N, b, b0, M, budget);
      // (each half is smaller than the whole, or the search went on too long)
      if (s && s.x + s.y < N + M && s.u + s.v > 0) {
        rec(a0, a0 + s.x, b0, b0 + s.y);
        for (let k = 0; k < s.u - s.x; k++) pairs.push(a0 + s.x + k, b0 + s.y + k);
        rec(a0 + s.u, a1, b0 + s.v, b1);
      }
    }
    for (let k = 0; k < tail; k++) pairs.push(a1 + k, b1 + k);
  };
  // First the lines found once in each text, in the same order (patience diff): they cut a
  // large text with many changes into small stretches, which Myers' diff aligns quickly.
  const anchors = patience ? uniqueCommon(a, b) : [];
  let i = 0;
  let j = 0;
  for (let k = 0; k < anchors.length; k += 2) {
    rec(i, anchors[k], j, anchors[k + 1]);
    pairs.push(anchors[k], anchors[k + 1]);
    i = anchors[k] + 1;
    j = anchors[k + 1] + 1;
  }
  rec(i, a.length, j, b.length);
}

/** The longest run, in order, of index pairs of lines that `a` and `b` each have once. */
function uniqueCommon(a, b) {
  let ids = 0;
  for (const x of a) ids = Math.max(ids, x + 1);
  for (const x of b) ids = Math.max(ids, x + 1);
  const ca = new Int32Array(ids);
  const cb = new Int32Array(ids);
  const pb = new Int32Array(ids);
  for (const x of a) ca[x]++;
  b.forEach((x, j) => { cb[x]++; pb[x] = j; });
  const ci = [];
  const cj = [];
  a.forEach((x, i) => { if (ca[x] === 1 && cb[x] === 1) { ci.push(i); cj.push(pb[x]); } });
  // the longest increasing run of cj: patience sorting
  const tails = []; // tails[l]: the candidate ending the best run of length l + 1
  const prev = new Int32Array(ci.length);
  for (let c = 0; c < ci.length; c++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cj[tails[mid]] < cj[c]) lo = mid + 1; else hi = mid;
    }
    prev[c] = lo ? tails[lo - 1] : -1;
    tails[lo] = c;
  }
  const out = new Array(tails.length * 2);
  for (let c = tails.length ? tails[tails.length - 1] : -1, k = tails.length - 1; c >= 0; c = prev[c], k--) {
    out[2 * k] = ci[c];
    out[2 * k + 1] = cj[c];
  }
  return out;
}

/**
 * The snake (x, y) to (u, v) halfway along a shortest edit script from a[a0..a0+N) to
 * b[b0..b0+M); null when that takes more than the budget left.
 */
function middleSnake(a, a0, N, b, b0, M, budget) {
  const max = Math.ceil((N + M) / 2);
  const off = max + 1;
  const vf = new Int32Array(2 * max + 3);
  const vb = new Int32Array(2 * max + 3);
  const delta = N - M;
  const odd = (delta & 1) !== 0;
  for (let d = 0; d <= max; d++) {
    budget.left -= 4 * d + 2;
    if (budget.left < 0) return null;
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1]) ? vf[off + k + 1] : vf[off + k - 1] + 1;
      let y = x - k;
      const x0 = x;
      const y0 = y;
      while (x < N && y < M && a[a0 + x] === b[b0 + y]) { x++; y++; }
      vf[off + k] = x;
      const kb = delta - k; // the same diagonal, counted from the end
      if (odd && kb >= -(d - 1) && kb <= d - 1 && x + vb[off + kb] >= N) return { x: x0, y: y0, u: x, v: y };
    }
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && vb[off + k - 1] < vb[off + k + 1]) ? vb[off + k + 1] : vb[off + k - 1] + 1;
      let y = x - k;
      const x0 = x;
      const y0 = y;
      while (x < N && y < M && a[a0 + N - 1 - x] === b[b0 + M - 1 - y]) { x++; y++; }
      vb[off + k] = x;
      const kf = delta - k;
      if (!odd && kf >= -d && kf <= d && x + vf[off + kf] >= N) return { x: N - x, y: M - y, u: N - x0, v: M - y0 };
    }
  }
  return null;
}

/** Where `b` differs from `a`, in order: lines [o1, o2) of `a` became [b1, b2) of `b`. */
function hunks(a, b, budget, patience = true) {
  const pairs = [];
  myers(a, b, pairs, budget, patience);
  const out = [];
  let i = 0;
  let j = 0;
  for (let p = 0; p <= pairs.length; p += 2) {
    const pi = p < pairs.length ? pairs[p] : a.length;
    const pj = p < pairs.length ? pairs[p + 1] : b.length;
    if (pi > i || pj > j) out.push({ o1: i, o2: pi, b1: j, b2: pj });
    i = pi + 1;
    j = pj + 1;
  }
  return out;
}

const sameLines = (x, y) => x.length === y.length && x.every((l, k) => l === y[k]);

/**
 * Merges the changes `mine` and `theirs` each made to `base`.
 * @param {string} base @param {string} mine @param {string} theirs
 * @param {{theirsSha?: string|null, theirsLabel?: string}} [opts] GitHub's version, for its
 *   conflict label; or the label itself (another device's draft: `draftLabel`)
 * @returns {{text: string, conflicts: {line: number, base: string, mine: string, theirs: string}[]}}
 *   the merged text, and the conflicts written into it (`line`: its `<<<<<<<` line, from 0).
 *   The text has the line endings of `mine` (CRLF if most of its lines end so).
 */
export function merge3(base, mine, theirs, opts = {}) {
  const label = opts.theirsLabel || theirsLabel(opts.theirsSha);
  const crlf = (mine.match(/\r\n/g) || []).length * 2 > (mine.match(/\n/g) || []).length;
  const lf = (t) => t.replace(/\r\n?/g, '\n');
  const O = splitLines(lf(base));
  const A = splitLines(lf(mine));
  const B = splitLines(lf(theirs));
  // lines as numbers, so that comparing two is cheap
  const ids = new Map();
  const num = (ls) => Int32Array.from(ls, (l) => {
    let n = ids.get(l);
    if (n === undefined) ids.set(l, (n = ids.size));
    return n;
  });
  const [o, a, b] = [num(O), num(A), num(B)];
  const budget = { left: DIFF_BUDGET };
  const all = [
    ...hunks(o, a, budget).map((h) => ({ ...h, side: 0 })),
    ...hunks(o, b, budget).map((h) => ({ ...h, side: 1 })),
  ].sort((x, y) => x.o1 - y.o1 || x.o2 - y.o2);

  const out = [];
  const conflicts = [];
  let lines = 0; // lines in `out`
  const emit = (ls) => { for (const l of ls) out.push(l); lines += ls.length; };
  const nl = (ls) => ls.map((l, k) => (k === ls.length - 1 && !l.endsWith('\n') ? `${l}\n` : l));
  let at = 0; // the base lines before this one are merged
  for (let g = 0; g < all.length;) {
    // the changes that overlap or touch, from either side, make one stretch [lo, hi) of base
    const lo = all[g].o1;
    let hi = all[g].o2;
    const group = [all[g++]];
    while (g < all.length && all[g].o1 <= hi) {
      hi = Math.max(hi, all[g].o2);
      group.push(all[g++]);
    }
    emit(O.slice(at, lo));
    at = hi;
    // what a side made of the stretch (null: left it as it was)
    const made = (s, X) => {
      const hs = group.filter((h) => h.side === s);
      if (!hs.length) return null;
      const first = hs[0];
      const last = hs[hs.length - 1];
      return X.slice(first.b1 - (first.o1 - lo), last.b2 + (hi - last.o2));
    };
    const ma = made(0, A);
    const mb = made(1, B);
    if (!mb || (ma && sameLines(ma, mb))) { emit(ma); continue; }
    if (!ma) { emit(mb); continue; }
    // both changed it, differently: the lines they agree on at either end are no conflict
    let p = 0;
    while (p < ma.length && p < mb.length && ma[p] === mb[p]) p++;
    let s = 0;
    while (s < ma.length - p && s < mb.length - p && ma[ma.length - 1 - s] === mb[mb.length - 1 - s]) s++;
    emit(ma.slice(0, p));
    const cm = ma.slice(p, ma.length - s);
    const ct = mb.slice(p, mb.length - s);
    // a conflict at the very end of two texts that both end without a newline does too
    const last = (ls) => (ls.length ? ls[ls.length - 1] : '\n');
    const bare = hi === O.length && g === all.length && !s && !last(cm).endsWith('\n') && !last(ct).endsWith('\n');
    conflicts.push({ line: lines, base: O.slice(lo, hi).join(''), mine: cm.join(''), theirs: ct.join('') });
    emit([`<<<<<<< ${MINE}\n`, ...nl(cm), '=======\n', ...nl(ct), `>>>>>>> ${label}${bare ? '' : '\n'}`]);
    emit(ma.slice(ma.length - s));
  }
  emit(O.slice(at));
  const text = out.join('');
  return { text: crlf ? text.replace(/\n/g, '\r\n') : text, conflicts };
}

/**
 * The conflicts merge3 wrote into `text` that are still there, as [start, end) offsets: from
 * a `<<<<<<< mine` line to the end of the `>>>>>>> GitHub …` (or `>>>>>>> draft from …`) line that closes it (or a marker
 * line alone, when the rest of its block is gone).
 */
export function findConflicts(text) {
  const out = [];
  const re = /^(?:<<<<<<< mine|>>>>>>> (?:GitHub(?: \([0-9a-f]{1,40}\))?|draft from [^\r\n]{1,60}))\r?$/gm;
  const lineEnd = (i) => { const e = text.indexOf('\n', i); return e < 0 ? text.length : e; };
  let open = -1;
  for (let m; (m = re.exec(text));) {
    if (m[0][0] === '<') {
      if (open >= 0) out.push({ start: open, end: lineEnd(open) });
      open = m.index;
    } else {
      out.push({ start: open >= 0 ? open : m.index, end: m.index + m[0].length });
      open = -1;
    }
  }
  if (open >= 0) out.push({ start: open, end: lineEnd(open) });
  return out;
}
