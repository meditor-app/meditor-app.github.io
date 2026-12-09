// The quick switcher (Ctrl+P): a fuzzy match of what is typed against the files of the
// branch, recent ones first, and, after '#' (or '@'), against the headings of the open
// document — its outline; after '>' or '?', meditor's commands or its keyboard shortcuts
// (commands.js). Pure; src/ui/quickswitch.js shows the dialog.

import { escapeHtml } from './markdown.js';
import { headingAnchors } from './linkassist.js';

const PREFIXES = { '#': 'heading', '@': 'heading', '>': 'command', '?': 'shortcut' };

/**
 * What the query asks for: the files ('file'), the open document's headings ('heading', when
 * it starts with '#' or '@'), meditor's commands ('command', after '>') or its keyboard
 * shortcuts ('shortcut', after '?'), and the text to match.
 * @returns {{mode: 'file'|'heading'|'command'|'shortcut', text: string}}
 */
export function parseQuery(q) {
  const s = String(q ?? '').trimStart();
  const mode = PREFIXES[s[0]];
  if (mode) return { mode, text: s.slice(1).trim() };
  return { mode: 'file', text: s.trim() };
}

/** What a query for `mode` starts with ('' for the files). */
export const queryPrefix = (mode) => ({ heading: '#', command: '>', shortcut: '?' })[mode] ?? '';

/** The query `q` for `mode` instead: its prefix, if any, in place of the one it has. */
export const withMode = (q, mode) => queryPrefix(mode) + String(q ?? '').replace(/^\s*[#@>?]/, '');

// ---------------------------------------------------------------- the fuzzy match

const SEPARATOR = /[-_ ()[\]]/;
const isLower = (c) => c !== c.toUpperCase() && c === c.toLowerCase();
const isUpper = (c) => c !== c.toLowerCase() && c === c.toUpperCase();

/** The bonus for a match at `j` of `t`: where a path segment, a word or a hump starts. */
function startBonus(t, j) {
  if (j === 0) return 10;
  const p = t[j - 1];
  if (p === '/') return 9;
  if (SEPARATOR.test(p)) return 7;
  if (p === '.') return 4; // an extension, or a dotted name

  if (isLower(p) && isUpper(t[j])) return 6; // camelCase
  if (!/[\p{L}\p{N}]/u.test(p)) return 5;
  return 0;
}

const CONSECUTIVE = 6; // a match right after the previous one
const IN_BASENAME = 2; // a match in the file's own name, not its directories
const GAP = 0.25; // per character skipped between two matches
const LEAD = 0.03; // per character before the first match
const LENGTH = 0.01; // per character of the target: of equal matches, the shorter wins

/**
 * Whether the characters of `query` appear in `target` in order (ignoring case, and
 * spaces in the query), and how well: runs of consecutive characters, matches at the start
 * of a path segment, a word or a camelCase hump, and in the base name (after the last '/')
 * score higher; skipped characters cost a little. Of the ways the query fits, the best one.
 * @returns {{score: number, positions: number[]} | null} positions: of the matched
 *   characters in `target`, ascending; null when the query does not fit.
 */
export function fuzzyMatch(query, target) {
  return matchQuery(prepareQuery(query), target);
}

/**
 * `s` in lower case, as fuzzyMatch compares it: character by character where lower-casing
 * the whole would change its length (U+0130 İ is 'i̇', two), which would put the positions
 * off; such a character stays as it is (#129).
 */
function fold(s) {
  const l = s.toLowerCase();
  if (l.length === s.length) return l;
  let out = '';
  for (const c of s) out += c.toLowerCase().length === c.length ? c.toLowerCase() : c;
  return out;
}

/**
 * The query as fuzzyMatch compares it: lower case, without spaces, in UTF-16 units as the
 * target is (an emoji is two, each matched in turn: #129).
 */
function prepareQuery(query) {
  const typed = fold(String(query).replace(/\s+/g, ''));
  return { q: typed.split(''), typed };
}

// The scratch space of matchQuery, grown as needed and kept: a switcher that ranks every file
// of a large tree at each keystroke (#124) allocates nothing per file but the answer.
const KEEP = 1 << 18;
let scores = new Float64Array(256);
let froms = new Int32Array(256);
const lo = [];
const hi = [];

function matchQuery({ q, typed }, target) {
  const t = String(target);
  if (!q.length) return { score: 0, positions: [] };
  const lower = fold(t);
  const n = lower.length;
  const m = q.length;
  if (m > n) return null;
  // Where each q[i] can be in a match: from its earliest place (each character as early as it
  // goes; none: not even a subsequence) to its latest (each as late). Only these windows of
  // the table below are worked out; a cell outside one is on no complete match.
  for (let i = 0, j = 0; i < m; i++, j++) {
    j = lower.indexOf(q[i], j);
    if (j < 0) return null;
    lo[i] = j;
  }
  for (let i = m - 1, j = n; i >= 0; i--) hi[i] = j = lower.lastIndexOf(q[i], j - 1);
  const base = t.lastIndexOf('/') + 1;
  const NEG = -Infinity;
  // s[i*n + j]: the best score with q[i] matched at j; from[i*n + j]: where q[i-1] was.
  // Row i is written in its window only; row i-1 is read in its own (outside: no match).
  let s = scores;
  let from = froms;
  if (s.length < m * n) {
    s = new Float64Array(m * n);
    from = new Int32Array(m * n);
    if (m * n <= KEEP) [scores, froms] = [s, from]; // (a huge one is not held on to)
  }
  for (let i = 0; i < m; i++) {
    const row = i * n;
    const prow = row - n;
    const plo = i > 0 ? lo[i - 1] : 0;
    const phi = i > 0 ? hi[i - 1] : -1;
    let best = NEG; // max over k < j-1 of s[i-1][k] + GAP * k
    let bestK = -1;
    // (the k before this row's window)
    for (let k = plo, e = Math.min(lo[i] - 3, phi); k <= e; k++) {
      const v = s[prow + k];
      if (v !== NEG && v + GAP * k > best) {
        best = v + GAP * k;
        bestK = k;
      }
    }
    for (let j = lo[i]; j <= hi[i]; j++) {
      if (i > 0) {
        const k = j - 2;
        if (k >= plo && k <= phi) {
          const v = s[prow + k];
          if (v !== NEG && v + GAP * k > best) {
            best = v + GAP * k;
            bestK = k;
          }
        }
      }
      if (lower[j] !== q[i]) {
        s[row + j] = NEG;
        continue;
      }
      const start = startBonus(t, j);
      const inName = j >= base ? IN_BASENAME : 0;
      const own = start + inName;
      if (i === 0) {
        s[j] = own - LEAD * j;
        continue;
      }
      let v = NEG;
      let k = -1;
      const prev = j - 1 <= phi ? s[prow + j - 1] : NEG;
      if (prev !== NEG) {
        // a run goes on (into a new word, if it starts here)
        v = prev + Math.max(CONSECUTIVE, start) + inName;
        k = j - 1;
      }
      if (best !== NEG) {
        const w = best - GAP * (j - 1) + own;
        if (w > v) {
          v = w;
          k = bestK;
        }
      }
      s[row + j] = v;
      from[row + j] = k;
    }
  }
  let end = -1;
  let score = NEG;
  for (let j = lo[m - 1], row = (m - 1) * n; j <= hi[m - 1]; j++) {
    const v = s[row + j];
    if (v > score) {
      score = v;
      end = j;
    }
  }
  if (end < 0) return null;
  const positions = new Array(m);
  for (let i = m - 1, j = end; i >= 0; j = from[i * n + j], i--) positions[i] = j;
  // the whole base name typed (with or without its extension) beats any partial one
  const name = lower.slice(base);
  if (name === typed || name.replace(/\.[^.]*$/, '') === typed) score += 20;
  return { score: score - LENGTH * n, positions };
}

/**
 * `text` cut where the characters at `positions` (ascending, as fuzzyMatch gives them) start
 * and stop: runs of matched characters (`hit`) and the rest, in order, as plain text (for a
 * page to put in <mark>s and text nodes). `offset` is subtracted from the positions first (for
 * a part of the matched string).
 * @returns {{text: string, hit: boolean}[]}
 */
export function highlightParts(text, positions = [], offset = 0) {
  const s = String(text);
  const at = new Set(positions.map((p) => p - offset).filter((p) => p >= 0 && p < s.length));
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const hit = at.has(i);
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += s[i];
    else out.push({ text: s[i], hit });
  }
  return out;
}

/**
 * `text` as HTML, the characters at `positions` (ascending, as fuzzyMatch gives them) in
 * <mark>, everything escaped. `offset` is subtracted from the positions first (for a part
 * of the matched string).
 */
export function highlightHtml(text, positions = [], offset = 0) {
  return highlightParts(text, positions, offset)
    .map(({ text: t, hit }) => (hit ? `<mark>${escapeHtml(t)}</mark>` : escapeHtml(t))).join('');
}

// ---------------------------------------------------------------- files

/** How much being among the recent files is worth: the most recent most. */
const recentBonus = (rank) => Math.max(2, 12 - rank);

/**
 * The files to offer for `query`, best first, at most `limit`. `paths`: the files (text
 * ones; the caller leaves the others out). `recent`: paths opened lately, the most recent
 * first. With an empty query, the recent files come first in their order, then the rest by
 * path; otherwise every match is ranked by its score, recent files and Markdown ones
 * (`isMarkdown`) with a bonus, and the `current` file (open already) last among equals.
 * @returns {{path: string, positions: number[], recent: boolean}[]}
 */
export function rankFiles(query, paths, { recent = [], current = null, limit = 100, isMarkdown = () => false } = {}) {
  const rank = new Map();
  recent.forEach((p, i) => { if (!rank.has(p)) rank.set(p, i); });
  const all = [...new Set(paths)];
  if (!String(query).trim()) {
    const rec = all.filter((p) => rank.has(p) && p !== current).sort((a, b) => rank.get(a) - rank.get(b));
    const rest = all.filter((p) => !rank.has(p) && p !== current).sort((a, b) => a.localeCompare(b));
    const cur = current && all.includes(current) ? [current] : [];
    return [...rec, ...rest, ...cur].slice(0, limit).map((path) => ({ path, positions: [], recent: rank.has(path) }));
  }
  const q = prepareQuery(query);
  // the best `limit` so far, the worst of them first (a heap): of a large tree's thousands of
  // matches, most are turned away at a glance, and only those kept are sorted (#124)
  const top = new Heap(limit, better);
  for (let i = 0; i < all.length; i++) {
    const path = all[i];
    const r = matchQuery(q, path);
    if (!r) continue;
    let score = r.score;
    if (rank.has(path)) score += recentBonus(rank.get(path));
    if (isMarkdown(path)) score += 1;
    if (path === current) score -= 3;
    top.offer({ path, positions: r.positions, recent: rank.has(path), score, i });
  }
  return top.items.sort(better).map(({ path, positions, recent: rec }) => ({ path, positions, recent: rec }));
}

/**
 * The file list's filter (#130): the paths `query` fuzzily matches (as fuzzyMatch), best
 * first, at most `limit` of them, and how many match in all. Nothing but the match counts:
 * the list shows what is typed for, not what was opened lately.
 * @returns {{hits: {path: string, positions: number[]}[], total: number}}
 */
export function filterPaths(query, paths, limit = 500) {
  const q = prepareQuery(query);
  const top = new Heap(limit, better);
  let total = 0;
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i];
    const r = matchQuery(q, path);
    if (!r) continue;
    total++;
    top.offer({ path, positions: r.positions, score: r.score, i });
  }
  return { hits: top.items.sort(better).map(({ path, positions }) => ({ path, positions })), total };
}

/** The order of the hits: by score, then the shorter path, then by path, then as listed. */
const better = (a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path) || a.i - b.i;

/** At most `size` items, the greatest by `cmp` dropped first: `items[0]` is the greatest. */
class Heap {
  constructor(size, cmp) {
    this.size = size;
    this.cmp = cmp;
    this.items = [];
  }

  offer(x) {
    const h = this.items;
    if (h.length < this.size) {
      // up from the bottom
      let i = h.push(x) - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.cmp(h[p], h[i]) >= 0) break;
        [h[p], h[i]] = [h[i], h[p]];
        i = p;
      }
    } else if (h.length && this.cmp(x, h[0]) < 0) {
      // in place of the greatest, and down
      h[0] = x;
      for (let i = 0; ;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let g = i;
        if (l < h.length && this.cmp(h[l], h[g]) > 0) g = l;
        if (r < h.length && this.cmp(h[r], h[g]) > 0) g = r;
        if (g === i) break;
        [h[g], h[i]] = [h[i], h[g]];
        i = g;
      }
    }
  }
}

// ---------------------------------------------------------------- the outline

/**
 * The headings of a Markdown document, in order: their text as shown, level (1–6) and
 * source line (0-based). Read as the renderer reads the document, so that a '#' line in a
 * fenced code block, or in front matter, is no heading, and setext headings are.
 * @returns {{text: string, level: number, line: number, slug: string}[]}
 */
export function outline(text) {
  return headingAnchors(String(text)).map(({ text: t, level, line, slug }) => ({ text: t, level, line, slug }));
}

/**
 * The headings for `query`, in the document's order (an outline reads best in order), with
 * `best` the index of the one that matches best (-1 if none matches; 0 for an empty query).
 * @returns {{items: {text: string, level: number, line: number, positions: number[]}[], best: number}}
 */
export function filterHeadings(query, headings) {
  const q = String(query).trim();
  const items = [];
  let best = -1;
  let bestScore = -Infinity;
  for (const h of headings) {
    const r = q ? fuzzyMatch(q, h.text) : { score: 0, positions: [] };
    if (!r) continue;
    if (r.score > bestScore) {
      bestScore = r.score;
      best = items.length;
    }
    items.push({ text: h.text, level: h.level, line: h.line, positions: r.positions });
  }
  return { items, best };
}
