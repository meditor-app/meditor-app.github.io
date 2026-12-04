// The quick switcher (Ctrl+P): a fuzzy match of what is typed against the files of the
// branch, recent ones first, and, after '#' (or '@'), against the headings of the open
// document — its outline. Pure; src/ui/quickswitch.js shows the dialog.

import { escapeHtml } from './markdown.js';
import { headingAnchors } from './linkassist.js';

/**
 * What the query asks for: the files ('file'), or the open document's headings ('heading',
 * when it starts with '#' or '@'), and the text to match.
 * @returns {{mode: 'file'|'heading', text: string}}
 */
export function parseQuery(q) {
  const s = String(q ?? '').trimStart();
  if (s.startsWith('#') || s.startsWith('@')) return { mode: 'heading', text: s.slice(1).trim() };
  return { mode: 'file', text: s.trim() };
}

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
  const q = [...String(query).toLowerCase().replace(/\s+/g, '')];
  const t = String(target);
  const tl = t.toLowerCase();
  if (!q.length) return { score: 0, positions: [] };
  // a toLowerCase that changes the length (İ) would put the positions off: compare as is
  const lower = tl.length === t.length ? tl : t;
  const n = lower.length;
  const m = q.length;
  if (m > n) return null;
  // quick refusal: not even a subsequence
  for (let i = 0, j = 0; i < m; i++, j++) {
    j = lower.indexOf(q[i], j);
    if (j < 0) return null;
  }
  const base = t.lastIndexOf('/') + 1;
  const NEG = -Infinity;
  // s[i*n + j]: the best score with q[i] matched at j; from[i*n + j]: where q[i-1] was
  const s = new Float64Array(m * n).fill(NEG);
  const from = new Int32Array(m * n).fill(-1);
  for (let i = 0; i < m; i++) {
    let best = NEG; // max over k < j-1 of s[i-1][k] + GAP * k
    let bestK = -1;
    for (let j = i; j < n; j++) {
      if (i > 0 && j >= 2) {
        const k = j - 2;
        const v = s[(i - 1) * n + k];
        if (v !== NEG && v + GAP * k > best) {
          best = v + GAP * k;
          bestK = k;
        }
      }
      if (lower[j] !== q[i]) continue;
      const start = startBonus(t, j);
      const inName = j >= base ? IN_BASENAME : 0;
      const own = start + inName;
      if (i === 0) {
        s[j] = own - LEAD * j;
        continue;
      }
      let v = NEG;
      let k = -1;
      const prev = s[(i - 1) * n + j - 1];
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
      s[i * n + j] = v;
      from[i * n + j] = k;
    }
  }
  let end = -1;
  let score = NEG;
  for (let j = m - 1; j < n; j++) {
    const v = s[(m - 1) * n + j];
    if (v > score) {
      score = v;
      end = j;
    }
  }
  if (end < 0) return null;
  const positions = new Array(m);
  for (let i = m - 1, j = end; i >= 0; j = from[i * n + j], i--) positions[i] = j;
  // the whole base name typed (with or without its extension) beats any partial one
  const name = tl.slice(base);
  const typed = q.join('');
  if (name === typed || name.replace(/\.[^.]*$/, '') === typed) score += 20;
  return { score: score - LENGTH * n, positions };
}

/**
 * `text` as HTML, the characters at `positions` (ascending, as fuzzyMatch gives them) in
 * <mark>, everything escaped. `offset` is subtracted from the positions first (for a part
 * of the matched string).
 */
export function highlightHtml(text, positions = [], offset = 0) {
  const s = String(text);
  const at = new Set(positions.map((p) => p - offset).filter((p) => p >= 0 && p < s.length));
  let out = '';
  let open = false;
  for (let i = 0; i < s.length; i++) {
    const hit = at.has(i);
    if (hit && !open) out += '<mark>';
    if (!hit && open) out += '</mark>';
    open = hit;
    out += escapeHtml(s[i]);
  }
  return open ? `${out}</mark>` : out;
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
  const hits = [];
  for (const path of all) {
    const r = fuzzyMatch(query, path);
    if (!r) continue;
    let score = r.score;
    if (rank.has(path)) score += recentBonus(rank.get(path));
    if (isMarkdown(path)) score += 1;
    if (path === current) score -= 3;
    hits.push({ path, positions: r.positions, recent: rank.has(path), score });
  }
  hits.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return hits.slice(0, limit).map(({ path, positions, recent: rec }) => ({ path, positions, recent: rec }));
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
