// BibTeX's databases (.bib files) and what BibTeX makes of them for a LaTeX document: the
// entries it cites, in the order and with the labels its style gives, as the
// \begin{thebibliography} … \end{thebibliography} that BibTeX would write into the .bbl file.
// latex.js reads that LaTeX as it reads a document's own thebibliography, so the fields' TeX
// (accents, \emph, maths, {Protected} words) is rendered — and escaped — there, never here.
//
// Pure (no DOM): it runs in the render worker with latex.js.
//
// The reader is BibTeX's, forgiving: @string macros and `#` concatenation, @preamble and
// @comment skipped, {…} and "…" values with nested braces, the month macros, numbers bare. A
// malformed entry is skipped (from where it went wrong, the next `@` is looked for), and the
// whole reading is linear in the text: where a `{` is closed is known from one pass (a group
// never closed is known to be at once, not by reading to the end again).
//
// One style, plain's (authors, title, venue, volume(number), pages, publisher, year, then the
// DOI and the URL as links), whatever \bibliographystyle says: what the style changes here is
// the ORDER (sorted by author, year and title; or as cited: unsrt, ieeetr …), the LABELS (1, 2 …;
// alpha's [Len21]; none in an author–year list, natbib's plainnat …), and how first names are
// written (in full: plain; initials: abbrv, ieeetr; "Last, F.": splncs04, apalike).

import { TEXT_SYMBOLS, TEXT_ACCENTS } from './latexwords.js';

const MONTHS = { jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June', jul: 'July', aug: 'August',
  sep: 'September', oct: 'October', nov: 'November', dec: 'December' };
const MAX_ENTRIES = 50000;
const MAX_VALUE = 100000; // characters of one field's value

// ---------------------------------------------------------------- reading

/**
 * The entries of a .bib file's text: key → {type, key, fields: {name: TeX value}} (names and
 * types in lower case). `strings` (macro → value) is read and added to: give one map to several
 * files read in turn, as BibTeX reads them.
 * @param {string} text
 * @param {Map<string,string>} [strings]
 * @returns {Map<string, {type: string, key: string, fields: Object<string,string>}>}
 */
export function parseBib(text, strings = new Map()) {
  const s = String(text);
  const n = s.length;
  const entries = new Map();
  // depth[k]: braces open after s[k]; sufMin[k]: the least depth from s[k] to the end. A `{` at
  // k is closed iff the depth falls below its own somewhere after it.
  const depth = new Int32Array(n + 1);
  let d = 0;
  for (let k = 0; k < n; k++) {
    const c = s.charCodeAt(k);
    if (c === 123) d++;
    else if (c === 125) d--;
    depth[k] = d;
  }
  const sufMin = new Int32Array(n + 1);
  sufMin[n] = 2147483647;
  for (let k = n - 1; k >= 0; k--) sufMin[k] = Math.min(depth[k], sufMin[k + 1]);
  const closes = (k) => sufMin[k + 1] < depth[k];
  /** After the `{` at k is closed (it must close: closes(k)). */
  const groupEnd = (k) => {
    let dd = 0;
    for (let j = k; j < n; j++) {
      const c = s.charCodeAt(j);
      if (c === 123) dd++;
      else if (c === 125 && --dd === 0) return j + 1;
    }
    return n;
  };

  let i = 0;
  const ws = () => { while (i < n && /\s/.test(s[i])) i++; };
  const ident = () => {
    const m = /[^\s"#%'(),={}]+/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (!r) return null;
    i = m.lastIndex;
    return r[0];
  };
  /** A value (parts joined by #) from i; null if malformed. */
  const value = () => {
    let out = '';
    for (;;) {
      ws();
      const c = s[i];
      if (c === '{') {
        if (!closes(i)) return null;
        const e = groupEnd(i);
        out += s.slice(i + 1, e - 1);
        i = e;
      } else if (c === '"') {
        let j = i + 1;
        while (j < n && s[j] !== '"') {
          if (s[j] === '{') {
            if (!closes(j)) { i = j + 1; return null; }
            j = groupEnd(j);
          } else if (s[j] === '}') { i = j; return null; }
          else j++;
        }
        if (j >= n) { i = n; return null; }
        out += s.slice(i + 1, j);
        i = j + 1;
      } else if (/[0-9]/.test(c ?? '')) {
        const m = /[0-9]+/y;
        m.lastIndex = i;
        out += m.exec(s)[0];
        i = m.lastIndex;
      } else {
        const name = ident();
        if (!name) return null;
        const k = name.toLowerCase();
        out += strings.has(k) ? strings.get(k) : Object.hasOwn(MONTHS, k) ? MONTHS[k] : '';
      }
      if (out.length > MAX_VALUE) return null;
      ws();
      if (s[i] !== '#') return out;
      i++;
    }
  };

  while (i < n && entries.size < MAX_ENTRIES) {
    const at = s.indexOf('@', i);
    if (at < 0) break;
    i = at + 1;
    ws();
    const typeName = ident();
    if (!typeName || !/^[A-Za-z][\w-]*$/.test(typeName)) continue;
    const type = typeName.toLowerCase();
    ws();
    const open = s[i];
    if (open !== '{' && open !== '(') continue;
    const close = open === '{' ? '}' : ')';
    if (type === 'comment' || type === 'preamble') {
      // skipped whole (a comment's braces are its own)
      if (open === '{' && closes(i)) i = groupEnd(i);
      else i++;
      continue;
    }
    i++;
    if (type === 'string') {
      ws();
      const name = ident();
      ws();
      if (!name || s[i] !== '=') continue;
      i++;
      const v = value();
      if (v === null) continue;
      strings.set(name.toLowerCase(), v);
      ws();
      if (s[i] === close) i++;
      continue;
    }
    ws();
    const km = /[^\s,{}()"#%'=]*/y;
    km.lastIndex = i;
    const key = km.exec(s)[0];
    i = km.lastIndex;
    ws();
    if (!key || s[i] !== ',') {
      // (an entry with no key, or no fields: none)
      continue;
    }
    const fields = Object.create(null);
    let ok = true;
    for (;;) {
      ws();
      while (s[i] === ',') { i++; ws(); }
      if (i >= n) break;
      if (s[i] === close) { i++; break; }
      const name = ident();
      ws();
      if (!name || s[i] !== '=') { ok = false; break; }
      i++;
      const v = value();
      if (v === null) { ok = false; break; }
      const f = name.toLowerCase();
      if (!(f in fields)) fields[f] = v;
      ws();
      if (s[i] !== ',' && s[i] !== close) { ok = false; break; }
    }
    if (ok && !entries.has(key)) entries.set(key, { type, key, fields });
  }
  return entries;
}

/** The entries of several .bib texts, read in turn (their @strings shared; the first entry of a key kept), crossrefs resolved. */
export function readBibs(texts) {
  const strings = new Map();
  const all = new Map();
  for (const t of texts) {
    for (const [k, e] of parseBib(t, strings)) if (!all.has(k)) all.set(k, e);
  }
  const lower = new Map([...all.keys()].map((k) => [k.toLowerCase(), k]));
  for (const e of all.values()) {
    const ref = e.fields.crossref;
    if (!ref) continue;
    const parent = all.get(ref) ?? all.get(lower.get(ref.trim().toLowerCase()));
    if (!parent || parent === e) continue;
    for (const [f, v] of Object.entries(parent.fields)) {
      if (f === 'crossref' || f === 'key') continue;
      if (!(f in e.fields)) e.fields[f] = v;
    }
    if (!e.fields.booktitle && /^(?:proceedings|book|collection|mvbook|mvproceedings)$/.test(parent.type) && parent.fields.title) {
      e.fields.booktitle = parent.fields.title;
    }
  }
  return all;
}

// ---------------------------------------------------------------- TeX in values

/** Splits `s` at depth 0 of its braces where `re` (global, sticky-free) matches. */
function splitTop(s, re) {
  const out = [];
  let d = 0;
  let from = 0;
  for (let k = 0; k < s.length; k++) {
    const c = s[k];
    if (c === '{') d++;
    else if (c === '}') d = Math.max(0, d - 1);
    else if (d === 0) {
      re.lastIndex = k;
      const m = re.exec(s);
      if (m && m.index === k) {
        out.push(s.slice(from, k));
        from = k + m[0].length;
        k = from - 1;
      }
    }
  }
  out.push(s.slice(from));
  return out;
}

/** A TeX value as plain text: accents composed, symbols given, other commands and braces out. */
export function texToText(v) {
  let s = String(v);
  const accent = (a, l) => {
    const base = l === '\\i' ? 'i' : l === '\\j' ? 'j' : l;
    return base + (TEXT_ACCENTS[a] ?? '');
  };
  s = s.replace(/\\([`'^"~=.])\s*(?:\{\s*([A-Za-z]|\\[ij])\s*\}|([A-Za-z]|\\[ij]))/g, (m, a, x, y) => accent(a, x ?? y));
  s = s.replace(/\\([vuHckrdb])(?:\s*\{\s*([A-Za-z]|\\[ij])\s*\}|\s+([A-Za-z]))/g, (m, a, x, y) => accent(a, x ?? y));
  s = s.replace(/\\([A-Za-z]+)\s*/g, (m, name) => (Object.hasOwn(TEXT_SYMBOLS, name) ? TEXT_SYMBOLS[name] : ''));
  s = s.replace(/\\([&%$#_{}])/g, '$1').replace(/\\./g, '').replace(/[{}$]/g, '').replace(/~/g, ' ')
    .replace(/---/g, '—').replace(/--/g, '–').replace(/\s+/g, ' ');
  return s.trim().normalize('NFC');
}

/** Text for sorting: letters and digits, lower case, accents off. */
const purify = (v) => texToText(v).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N} ]/gu, '').toLowerCase().trim();

/** Collapses a value's white space (a field's line ends are spaces). */
const one = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------- names

/** The first letter's case of a name's word: 'l', 'u', or '' (none, or a {Protected} word). */
function wordCase(w) {
  let t = w;
  if (/^\{\\/.test(t)) t = t.slice(1); // {\"o}…: a special character, its letter's case
  else if (t.startsWith('{')) return '';
  t = t.replace(/^(?:\\(?:[A-Za-z]+|.)\s*\{?)+/, '');
  const m = /\p{L}/u.exec(t);
  if (!m) return '';
  return m[0] === m[0].toLowerCase() && m[0] !== m[0].toUpperCase() ? 'l' : 'u';
}

/**
 * The names of an author (editor) field, as BibTeX reads them: split at ` and ` (outside
 * braces); each "First von Last", "von Last, First" or "von Last, Jr, First". `others` (et al.)
 * is {others: true}.
 * @returns {{first: string, von: string, last: string, jr: string, others?: boolean}[]}
 */
export function parseNames(field) {
  const v = one(field);
  if (!v) return [];
  return splitTop(v, /\s+and\s+/iy).map((x) => x.trim()).filter(Boolean).slice(0, 500).map((name) => {
    if (name.toLowerCase() === 'others') return { first: '', von: '', last: '', jr: '', others: true };
    const parts = splitTop(name, /\s*,\s*/y).map((x) => x.trim());
    const words = (t) => splitTop(t, /[\s~]+/y).filter(Boolean);
    if (parts.length === 1) {
      const w = words(parts[0]);
      if (w.length <= 1) return { first: '', von: '', last: w[0] ?? '', jr: '' };
      // von: from the first lower-case word (not the last word) to the last lower-case one
      let a = -1;
      let b = -1;
      for (let k = 0; k < w.length - 1; k++) {
        if (wordCase(w[k]) === 'l') { if (a < 0) a = k; b = k; }
      }
      if (a < 0) return { first: w.slice(0, -1).join(' '), von: '', last: w[w.length - 1], jr: '' };
      return { first: w.slice(0, a).join(' '), von: w.slice(a, b + 1).join(' '), last: w.slice(b + 1).join(' '), jr: '' };
    }
    const vl = words(parts[0]);
    let k = 0;
    while (k < vl.length - 1 && wordCase(vl[k]) === 'l') k++;
    const von = vl.slice(0, k).join(' ');
    const last = vl.slice(k).join(' ');
    if (parts.length === 2) return { first: parts[1], von, last, jr: '' };
    return { first: parts.slice(2).join(', '), von, last, jr: parts[1] };
  });
}

/** A first name's initials, in TeX: "Ondřej" → "O.", "Jean-Pierre" → "J.-P.", "{\v S}imon" → "{\v S}.". */
export function initials(first) {
  return splitTop(one(first), /[\s~]+/y).filter(Boolean).map((w) => splitTop(w, /-/y).map((p) => {
    if (!p) return '';
    let m;
    if (p.startsWith('{')) {
      let dd = 0;
      for (let k = 0; k < p.length; k++) {
        if (p[k] === '{') dd++;
        else if (p[k] === '}' && --dd === 0) return `${p.slice(0, k + 1)}.`;
      }
      return `${p}.`;
    }
    if ((m = /^\\(?:[A-Za-z]+|[^A-Za-z])\s*(?:\{[^{}]*\}|[A-Za-z])/.exec(p))) return `${m[0]}.`;
    if (/^[A-Z]\.$/.test(p)) return p;
    const cp = String.fromCodePoint(p.codePointAt(0));
    return `${cp}.`;
  }).join('-')).join('~');
}

const lastOf = (nm) => [nm.von, nm.last].filter(Boolean).join(' ');

/** One name, in TeX, as the style writes it. */
function nameTex(nm, how) {
  if (nm.others) return 'others';
  const first = how === 'full' ? one(nm.first) : initials(nm.first);
  const last = lastOf(nm);
  const jr = nm.jr ? `, ${nm.jr}` : '';
  if (how === 'lastfirst') return `${last}${jr}${first ? `, ${first}` : ''}`;
  return `${first ? `${first} ` : ''}${last}${jr}`;
}

/** A list of names, in TeX: "A", "A and B", "A, B, and C" (splncs04's "A, B, C"); others → et al. */
function namesTex(list, how) {
  const others = list.some((x) => x.others);
  const t = list.filter((x) => !x.others).map((x) => nameTex(x, how));
  if (!t.length) return '';
  if (others) return t.length > 1 ? `${t.join(', ')}, et~al.` : `${t[0]} et~al.`;
  if (how === 'lastfirst') return t.join(', ');
  if (t.length === 1) return t[0];
  if (t.length === 2) return `${t[0]} and ${t[1]}`;
  return `${t.slice(0, -1).join(', ')}, and ${t[t.length - 1]}`;
}

/** "Lengál", "Lengál and Vojnar", "Lengál et al.": as an author–year citation names them (plain text). */
function shortAuthors(list) {
  const real = list.filter((x) => !x.others);
  if (!real.length) return '';
  const t = real.map((x) => texToText(lastOf(x)));
  if (real.length === 1 && list.length === 1) return t[0];
  if (real.length === 2 && list.length === 2) return `${t[0]} and ${t[1]}`;
  return `${t[0]} et al.`;
}

// ---------------------------------------------------------------- styles

/**
 * How a bibliography style (\bibliographystyle's name, or biblatex's options) orders and
 * labels: {order: 'sorted'|'cited', labels: 'numeric'|'alpha'|'authoryear', names: 'full'|
 * 'abbrv'|'lastfirst', lower: whether titles are lower-cased (plain.bst's change.case)}.
 * @param {string} name  the .bst's name ('' for none)
 * @param {{biblatex?: string, natbib?: string}} [pkg]  the packages' options
 */
export function bibStyle(name, pkg = {}) {
  const st = String(name || '').trim().toLowerCase();
  let s = { order: 'sorted', labels: 'numeric', names: 'full', lower: true };
  if (pkg.biblatex !== undefined) {
    const o = Object.fromEntries(String(pkg.biblatex).split(',').map((x) => x.split('=').map((y) => y.trim().toLowerCase())));
    const style = o.style ?? o.citestyle ?? o.bibstyle ?? 'numeric';
    s = { order: 'sorted', labels: 'numeric', names: 'full', lower: false };
    if (/^(?:authoryear|apa|chicago|mla|ext-authoryear)/.test(style)) s.labels = 'authoryear';
    else if (/^alphabetic/.test(style)) s.labels = 'alpha';
    if (/^(?:ieee|nature|science|phys|chem|lncs)/.test(style)) { s.order = 'cited'; s.names = 'abbrv'; }
    if (o.sorting === 'none') s.order = 'cited';
    else if (o.sorting) s.order = 'sorted';
    if (o.giveninits === 'true' || o.firstinits === 'true') s.names = 'abbrv';
    return s;
  }
  if (/^(?:abbrv|acm|siam|amsplain|ieeetr|ieeetran|ieeetrann|ieeetrans|ieeetranurl|ieeetrans|elsarticle-num|abbrvurl)$/.test(st) || st.startsWith('ieeetr')) s.names = 'abbrv';
  if (/^(?:unsrt|unsrturl|ieeetr|ieeetran\w*|unsrtnat|splncs03|elsarticle-num|naturemag|nature|vancouver|plos\w*|phjcp|apsrev\w*|achemso)$/.test(st)) s.order = 'cited';
  if (/^(?:alpha|alphaurl|amsalpha|alphadin|abbrvalpha)$/.test(st)) s.labels = 'alpha';
  if (/^(?:splncs\d*|llncs|apalike|apa\w*|chicago\w*|agsm|dcu|kluwer|spbasic|spmpsci|spphys|elsarticle-harv)$/.test(st)) s.names = 'lastfirst';
  if (/nat$|^(?:apalike|apa\w*|chicago\w*|agsm|dcu|harvard|named|kluwer|spbasic|elsarticle-harv|ecta|aer|jfm)$/.test(st)) s.labels = 'authoryear';
  if (/^ieeetran|^splncs|^llncs|^acm|nat$/.test(st)) s.lower = false;
  if (/^abbrvnat$/.test(st)) s.names = 'abbrv';
  if (s.labels === 'authoryear' && pkg.natbib !== undefined && /\bnumbers\b/.test(pkg.natbib)) s.labels = 'numeric';
  return s;
}

/** A title as plain.bst's change.case "t" writes it: lower case but its first letter, a letter after a colon, and what braces protect. */
export function sentenceCase(t) {
  let d = 0;
  let out = '';
  let first = true;
  let afterColon = false;
  for (let k = 0; k < t.length; k++) {
    const c = t[k];
    if (c === '{') {
      d++;
      out += c;
      first = false;
      continue;
    }
    if (c === '}') { d = Math.max(0, d - 1); out += c; continue; }
    if (c === '\\') {
      // a command's name keeps its case (\LaTeX, \emph)
      const m = /^\\(?:[A-Za-z]+|.)/.exec(t.slice(k, k + 64));
      out += m[0];
      k += m[0].length - 1;
      continue;
    }
    if (d === 0 && /\p{L}/u.test(c)) {
      out += first || afterColon ? c : c.toLowerCase();
      first = false;
      afterColon = false;
      continue;
    }
    if (c === ':') afterColon = true;
    else if (!/\s/.test(c)) afterColon = false;
    out += c;
  }
  return out;
}

// ---------------------------------------------------------------- the bibliography

/** Sentences joined: ". " between them, none doubled after one that ends in . ? or !. */
function sentences(list) {
  let out = '';
  for (const raw of list) {
    const s = raw && raw.trim();
    if (!s) continue;
    if (out) out += /[.?!]\}*$/.test(out) ? ' ' : '. ';
    out += s;
  }
  return out && !/[.?!]\}*$/.test(out) ? `${out}.` : out;
}

const pagesTex = (p) => one(p).replace(/\s*(?<!-)-(?!-)\s*|\s*--+\s*/g, '--');
const comma = (...xs) => xs.map((x) => x && x.trim()).filter(Boolean).join(', ');
/** A URL as \url's argument: no braces, no white space. */
const urlArg = (u) => one(u).replace(/[{}\s]/g, '').replace(/\\url/, '');

/** One entry as LaTeX (the text after its \bibitem). */
function entryTex(e, style) {
  const f = e.fields;
  const v = (k) => one(f[k]);
  const how = style.names;
  const authors = parseNames(f.author);
  const editors = parseNames(f.editor);
  const eds = editors.length ? `${namesTex(editors, how)}, ${editors.length > 1 ? 'editors' : 'editor'}` : '';
  const who = authors.length ? namesTex(authors, how) : eds;
  let title = v('title');
  const t = e.type;
  const book = /^(?:book|inbook|proceedings|collection|mvbook|mvproceedings|manual|phdthesis|thesis|booklet|reference)$/.test(t);
  if (style.lower && title && !book) title = sentenceCase(title);
  const year = [v('month'), v('year') || (v('date') && v('date').slice(0, 4))].filter(Boolean).join(' ');
  const pages = v('pages') ? pagesTex(v('pages')) : '';
  const vol = v('volume');
  const num = v('number') || v('issue');
  const out = [who];
  const series = vol && v('series') ? `volume ${vol} of \\emph{${v('series')}}` : vol ? `volume ${vol}` : v('series');
  const pubAddr = comma(v('publisher') || v('organization'), v('address') || v('location'));
  switch (t) {
    case 'article': {
      out.push(title);
      let j = v('journal') || v('journaltitle') ? `\\emph{${v('journal') || v('journaltitle')}}` : '';
      let vn = vol ? `${vol}${num ? `(${num})` : ''}` : num ? `(${num})` : '';
      if (pages) vn = vn ? `${vn}:${pages}` : `pages ${pages}`;
      j = comma(j, vn, year);
      out.push(j);
      break;
    }
    case 'inproceedings': case 'conference': case 'incollection': case 'inbook': case 'inreference': {
      out.push(t === 'inbook' && !f.booktitle ? `\\emph{${title}}` : title);
      const bt = v('booktitle') || (t === 'inbook' ? '' : '');
      const inPart = bt ? `In ${editors.length && authors.length ? `${eds}, ` : ''}\\emph{${bt}}` : '';
      out.push(comma(inPart, series, v('chapter') ? `chapter ${v('chapter')}` : '', pages ? `pages ${pages}` : '', pubAddr ? '' : year));
      if (pubAddr) out.push(comma(pubAddr, year));
      break;
    }
    case 'book': case 'proceedings': case 'collection': case 'mvbook': case 'mvproceedings': case 'booklet': case 'manual': case 'reference': {
      out.push(title ? `\\emph{${title}}` : '');
      out.push(comma(series, v('edition') ? `${v('edition')} edition` : ''));
      out.push(comma(pubAddr, v('howpublished'), year));
      break;
    }
    case 'phdthesis': case 'mastersthesis': case 'thesis': {
      out.push(t === 'mastersthesis' ? title : `\\emph{${title}}`);
      const kind = v('type') || (t === 'mastersthesis' ? 'Master\'s thesis' : 'PhD thesis');
      out.push(comma(kind, v('school') || v('institution'), v('address'), year));
      break;
    }
    case 'techreport': case 'report': {
      out.push(title);
      out.push(comma(`${v('type') || 'Technical Report'}${num ? ` ${num}` : ''}`, v('institution'), v('address'), year));
      break;
    }
    default: { // misc, online, unpublished, electronic, software, dataset …
      out.push(title);
      out.push(comma(v('howpublished'), v('organization') || v('publisher'), year));
    }
  }
  if (f.note) out.push(v('note'));
  if (f.eprint && /arxiv/i.test(`${f.eprinttype ?? ''}${f.archiveprefix ?? ''}`)) out.push(`arXiv:\\href{https://arxiv.org/abs/${urlArg(f.eprint)}}{${urlArg(f.eprint)}}`);
  if (f.doi) {
    const doi = urlArg(f.doi).replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:)/i, '');
    out.push(`\\url{https://doi.org/${doi}}`);
  }
  if (f.url && !(f.doi && /doi\.org\//i.test(f.url))) {
    out.push(`\\url{${urlArg(f.url)}}${f.urldate ? ` (accessed ${v('urldate')})` : ''}`);
  }
  return sentences(out);
}

/** The year as a label wants it: its digits (an entry with none: n.d.). */
const yearOf = (e) => (/\d{4}/.exec(e.fields.year ?? e.fields.date ?? '') ?? [''])[0];

/** alpha.bst's label: Len21, LRV21, LRV+21, from the authors' (editors') last names, or the key. */
function alphaLabel(e) {
  const list = parseNames(e.fields.author).length ? parseNames(e.fields.author) : parseNames(e.fields.editor);
  const real = list.filter((x) => !x.others);
  const letters = (x) => texToText(lastOf(x)).replace(/[^\p{L}\p{N}]/gu, '');
  let pre;
  if (!real.length) pre = texToText(e.fields.key ?? e.key).replace(/[^\p{L}\p{N}]/gu, '').slice(0, 3);
  else if (real.length === 1 && list.length === 1) pre = letters(real[0]).slice(0, 3);
  else {
    pre = real.slice(0, real.length > 4 ? 3 : 4).map((x) => letters(x).slice(0, 1)).join('');
    if (real.length > 4 || list.length > real.length) pre += '+';
  }
  return pre + yearOf(e).slice(2);
}

let last = { texts: [], db: null }; // the last .bib files read (a document rendered again reads the same)

/**
 * The bibliography BibTeX would make: `cited` keys (in the order cited; `all`: every entry,
 * \nocite{*}) of the .bib files' `texts`, ordered and labelled by `style` (bibStyle()), as
 * LaTeX (\begin{thebibliography} …; '' if none is cited), with what citations need of each
 * entry: key → {label, author (plain text, short), year}. `missing`: the cited keys not found.
 * @param {string[]} texts
 * @param {{cited: string[], all?: boolean, style: ReturnType<typeof bibStyle>}} opts
 */
export function bibliographyTex(texts, { cited, all = false, style }) {
  if (!(last.db && last.texts.length === texts.length && last.texts.every((t, k) => t === texts[k]))) last = { texts: [...texts], db: readBibs(texts) };
  const db = last.db;
  const lower = new Map();
  for (const k of db.keys()) if (!lower.has(k.toLowerCase())) lower.set(k.toLowerCase(), k);
  const find = (k) => (db.has(k) ? k : lower.get(k.toLowerCase()));
  const keys = [];
  const seen = new Set();
  const missing = [];
  const alias = new Map(); // a key as cited → the entry's
  for (const k of cited) {
    const real = find(k);
    if (real === undefined) { if (!missing.includes(k)) missing.push(k); continue; }
    alias.set(k, real);
    if (!seen.has(real)) { seen.add(real); keys.push(real); }
  }
  if (all) for (const k of db.keys()) if (!seen.has(k)) { seen.add(k); keys.push(k); }
  let list = keys.map((k, n) => {
    const e = db.get(k);
    const names = parseNames(e.fields.author).length ? parseNames(e.fields.author) : parseNames(e.fields.editor);
    const sort = `${names.filter((x) => !x.others).map((x) => purify(`${lastOf(x)} ${x.first} ${x.jr}`)).join('  ') || purify(e.fields.key ?? e.key)}    ${yearOf(e)}    ${purify(e.fields.title ?? '')}`;
    return { e, n, sort, author: shortAuthors(names), year: yearOf(e) || 'n.d.', label: '' };
  });
  if (style.labels === 'alpha') {
    for (const x of list) x.label = alphaLabel(x.e);
    if (style.order === 'sorted') list.sort((a, b) => cmp(a.label.toLowerCase(), b.label.toLowerCase()) || cmp(a.sort, b.sort) || a.n - b.n);
  } else if (style.order === 'sorted') list.sort((a, b) => cmp(a.sort, b.sort) || a.n - b.n);
  if (style.labels === 'alpha') suffixes(list, (x) => x.label, (x, s) => { x.label += s; });
  if (style.labels === 'authoryear') suffixes(list, (x) => `${x.author}|${x.year}`, (x, s) => { x.year += s; });
  if (style.labels === 'numeric') list.forEach((x, k) => { x.label = String(k + 1); });
  const meta = new Map();
  for (const x of list) meta.set(x.e.key, { label: x.label, author: x.author, year: x.year });
  for (const [k, real] of alias) if (k !== real) meta.set(k, meta.get(real));
  list = list.map((x) => `\\bibitem[${x.label.replace(/[[\]{}\\%#]/g, '')}]{${x.e.key}} ${entryTex(x.e, style)}`);
  const tex = list.length ? `\\begin{thebibliography}{${list.length}}\n${list.join('\n')}\n\\end{thebibliography}\n` : '';
  return { tex, meta, missing, aliases: alias };
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** a, b, c … after the labels (keys) that several entries share, in their order. */
function suffixes(list, key, add) {
  const groups = new Map();
  for (const x of list) {
    const k = key(x);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.forEach((x, k) => add(x, k < 26 ? String.fromCharCode(97 + k) : String(k + 1)));
  }
}
