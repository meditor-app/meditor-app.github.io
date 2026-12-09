// HTML to Markdown, for pasting: what a web page, Google Docs or Word puts on the clipboard
// (text/html) becomes the Markdown that renders like it.
//
// Pure (no DOM), so it runs headless under `node --test`: a small tolerant tokenizer builds a
// tree the way a browser would for the HTML that clipboards hold (implied end tags of <p>,
// <li>, table cells; stray end tags ignored), and the tree is written out as GitHub-flavoured
// Markdown: headings, paragraphs, emphasis (also when only a style says bold, italic or
// struck, as in Google Docs and Word), code spans and blocks (with the language their class
// names), links, images, nested, ordered and task lists (Word's paragraph lists too), block
// quotes, tables, rules and line breaks, and maths (MathML, as `$…$` or `$$…$$`: its TeX from
// the annotation that meditor's own, MathJax's, KaTeX's and Wikipedia's carry). Scripts,
// styles, comments, forms and Word's conditional bits are dropped. Text is escaped so that it
// stays text (but not TeX: maths is not Markdown).
//
// The result is never put into the page as HTML: it goes into the editor as text, and the
// Markdown renderer (which sanitises) renders it like any other.

import { decodeEntities, safeUrl } from './markdown.js';
import { formatRows } from './table.js';

const VOID = new Set('area base br col embed hr img input keygen link meta param source track wbr'.split(' '));
// elements whose content is not markup, and not text a reader should get
const RAW = new Set('script style title textarea xmp noembed noframes noscript iframe'.split(' '));
const DROP = new Set([...RAW, 'head', 'template', 'svg', 'math', 'button', 'select', 'option', 'object', 'embed',
  'audio', 'video', 'canvas', 'map', 'datalist', 'input', 'meta', 'link', 'base', 'dialog']);
const BLOCK = new Set(('address article aside blockquote body center dd details dir div dl dt fieldset figcaption figure '
  + 'footer form h1 h2 h3 h4 h5 h6 header hgroup hr html li main menu nav ol p pre section summary table tbody '
  + 'td tfoot th thead tr ul caption').split(' '));
// an open <p> ends where one of these starts
const CLOSES_P = new Set(('address article aside blockquote center details dir div dl fieldset figcaption figure '
  + 'footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre section table ul').split(' '));
const MAX_DEPTH = 200;

// ---------------------------------------------------------------- the tree

/** @typedef {{tag: string, attrs: Record<string,string>, children: Array<Node|string>}} Node */

const el = (tag, attrs = {}) => ({ tag, attrs, children: [] });
const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

/** Reads the attributes of a tag from `i` (after its name); returns them and where the tag ends. */
function readAttrs(html, i) {
  const attrs = {};
  const n = html.length;
  for (;;) {
    while (i < n && (isWs(html[i]) || html[i] === '/')) i++;
    if (i >= n) return { attrs, end: n };
    if (html[i] === '>') return { attrs, end: i + 1 };
    let j = i;
    while (j < n && !isWs(html[j]) && html[j] !== '=' && html[j] !== '>' && !(html[j] === '/' && j > i)) j++;
    const name = html.slice(i, Math.max(j, i + 1)).toLowerCase();
    i = Math.max(j, i + 1);
    while (i < n && isWs(html[i])) i++;
    let value = '';
    if (html[i] === '=') {
      i++;
      while (i < n && isWs(html[i])) i++;
      const q = html[i];
      if (q === '"' || q === "'") {
        const e = html.indexOf(q, i + 1);
        value = html.slice(i + 1, e < 0 ? n : e);
        i = e < 0 ? n : e + 1;
      } else {
        j = i;
        while (j < n && !isWs(html[j]) && html[j] !== '>') j++;
        value = html.slice(i, j);
        i = j;
      }
    }
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
}

/** The tree of `html`, as a browser would build it for what clipboards hold. */
export function parseHtml(html) {
  html = String(html);
  // Windows clipboards (CF_HTML) mark the copied part; whatever is around it is the page's
  const s = html.indexOf('<!--StartFragment-->');
  const e = html.indexOf('<!--EndFragment-->');
  if (s >= 0 && e > s) html = html.slice(s + 20, e);
  const root = el('#root');
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const text = (t) => {
    if (!t) return;
    const c = top().children;
    if (typeof c[c.length - 1] === 'string') c[c.length - 1] += t;
    else c.push(t);
  };
  /** Closes the innermost open `names` element, if there is one below the first of `stop`. */
  const closeOpen = (names, stop) => {
    for (let k = stack.length - 1; k > 0; k--) {
      const t = stack[k].tag;
      if (names.includes(t)) { stack.length = k; return; }
      if (stop.includes(t)) return;
    }
  };
  const n = html.length;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { text(decodeEntities(html.slice(i))); break; }
    text(decodeEntities(html.slice(i, lt)));
    i = lt;
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    const c = html[i + 1];
    // <!doctype>, Word's <![if …]> and <![endif]>, <?xml …?>
    if (c === '!' || c === '?') {
      const end = html.indexOf('>', i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    const close = c === '/';
    const at = close ? i + 2 : i + 1;
    if (!/[a-zA-Z]/.test(html[at] || '')) { text('<'); i++; continue; }
    let j = at;
    while (j < n && !isWs(html[j]) && html[j] !== '>' && html[j] !== '/') j++;
    const tag = html.slice(at, j).toLowerCase();
    const { attrs, end } = readAttrs(html, j);
    i = end;
    if (close) {
      if (tag === 'br') { top().children.push(el('br')); continue; }
      if (tag === 'p' && !stack.some((x) => x.tag === 'p')) continue;
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag) { stack.length = k; break; }
      }
      continue;
    }
    if (RAW.has(tag)) {
      const m = html.slice(i).search(new RegExp(`</${tag}\\s*>`, 'i'));
      i = m < 0 ? n : html.indexOf('>', i + m) + 1;
      continue;
    }
    // implied end tags
    if (CLOSES_P.has(tag)) closeOpen(['p'], ['li', 'td', 'th', 'blockquote', 'div', 'dd', 'section', 'article']);
    if (tag === 'li') closeOpen(['li'], ['ul', 'ol', 'menu', 'dir']);
    if (tag === 'dt' || tag === 'dd') closeOpen(['dt', 'dd'], ['dl']);
    if (tag === 'tr') closeOpen(['tr'], ['table', 'thead', 'tbody', 'tfoot']);
    if (tag === 'td' || tag === 'th') closeOpen(['td', 'th'], ['tr', 'table']);
    if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') closeOpen(['thead', 'tbody', 'tfoot'], ['table']);
    const node = el(tag, attrs);
    top().children.push(node);
    if (!VOID.has(tag) && stack.length < MAX_DEPTH) stack.push(node);
  }
  return root;
}

// ---------------------------------------------------------------- reading the tree

const styleOf = (node) => {
  const out = {};
  for (const d of (node.attrs?.style || '').split(';')) {
    const k = d.indexOf(':');
    if (k > 0) out[d.slice(0, k).trim().toLowerCase()] = d.slice(k + 1).trim().toLowerCase();
  }
  return out;
};

const MONO = /\b(?:mono|monospace|courier|consolas|menlo|monaco|inconsolata)\b/;

/** What a node's style says about weight, slant, strike and code: true, false, or undefined. */
function styled(node) {
  const st = styleOf(node);
  const r = {};
  const w = st['font-weight'];
  if (w) r.bold = w === 'bold' || w === 'bolder' || +w >= 600;
  const f = st['font-style'];
  if (f) r.italic = f === 'italic' || f === 'oblique';
  const d = st['text-decoration'] || st['text-decoration-line'];
  if (d && d.includes('line-through')) r.strike = true;
  if (st['font-family'] && MONO.test(st['font-family'])) r.code = true;
  if (/\bmso-list:\s*ignore\b/.test(node.attrs?.style?.toLowerCase() || '')) r.ignore = true;
  return r;
}

const hasClass = (node, re) => re.test(node.attrs?.class || '');

/** Whether the element holds a block (a GDocs <b> wrapper holds the whole copy). */
function hasBlock(node, memo = new Map()) {
  if (typeof node === 'string') return false;
  if (memo.has(node)) return memo.get(node);
  const r = node.children.some((c) => typeof c !== 'string' && (isDisplayMath(c) || (!DROP.has(c.tag) && (BLOCK.has(c.tag) || hasBlock(c, memo)))));
  memo.set(node, r);
  return r;
}

/** The text of an element, as a <pre> shows it: line breaks at <br> and between block children. */
function preText(node) {
  let out = '';
  for (const c of node.children) {
    if (typeof c === 'string') out += c;
    else if (c.tag === 'br') out += '\n';
    else if (DROP.has(c.tag) || styled(c).ignore) continue;
    else if (BLOCK.has(c.tag)) {
      if (out && !out.endsWith('\n')) out += '\n';
      const s = preText(c);
      out += s.endsWith('\n') ? s : s + '\n';
    } else out += preText(c);
  }
  return out;
}

/** The language a code block names: language-x, lang-x, highlight-source-x, lang="x". */
function codeLang(...nodes) {
  for (const n of nodes) {
    if (!n || typeof n === 'string') continue;
    const m = (n.attrs.class || '').match(/(?:^|\s)(?:language|lang|highlight-source|brush:)-?([\w+#.-]+)/i);
    if (m) return m[1].toLowerCase();
    const l = n.attrs.lang || n.attrs['data-lang'] || n.attrs['data-language'];
    if (l && /^[\w+#.-]+$/.test(l)) return l.toLowerCase();
  }
  return '';
}

// ---------------------------------------------------------------- writing Markdown

// placeholders, so that what is already Markdown is not escaped or collapsed again
const BR = '\u0001';
const KEEP_OPEN = '\u0002';
const KEEP_CLOSE = '\u0003';

class Writer {
  constructor(deck = false) {
    this.deck = deck; // the paste goes into a jimbeamer deck
    this.kept = [];
    this.formatted = false; // anything beyond plain paragraphs
  }

  keep(s) {
    this.kept.push(s);
    return `${KEEP_OPEN}${this.kept.length - 1}${KEEP_CLOSE}`;
  }

  restore(s) {
    const re = new RegExp(`${KEEP_OPEN}(\\d+)${KEEP_CLOSE}`, 'g');
    // a kept piece may hold others (a link's text)
    for (let k = 0; k < 5 && s.includes(KEEP_OPEN); k++) s = s.replace(re, (_, n) => this.kept[+n]);
    return s;
  }

  /** Text, escaped so that Markdown takes it as text. */
  esc(s, ctx) {
    s = s.replace(/[\\`*[\]~]/g, '\\$&')
      .replace(/<(?=[a-zA-Z/!?])/g, '\\<')
      .replace(/&(?=#?[a-zA-Z0-9]+;)/g, '\\&');
    // "_" emphasises only at the edge of a word
    const t = s;
    s = t.replace(/_/g, (m, k) => (/[\p{L}\p{N}]/u.test(t[k - 1] || '') && /[\p{L}\p{N}]/u.test(t[k + 1] || '') ? '_' : '\\_'));
    if (ctx.table) s = s.replace(/\|/g, '\\|');
    return s;
  }

  // ---- inline

  inline(nodes, ctx) {
    let out = '';
    for (const c of nodes) out += this.inlineNode(c, ctx);
    return out;
  }

  inlineNode(node, ctx) {
    if (typeof node === 'string') {
      if (ctx.code) return node.replace(/\s+/g, ' ');
      return this.esc(node.replace(/[\s\u00a0]+/g, ' '), ctx);
    }
    const tag = node.tag;
    // (KaTeX's visual copy of a formula, beside its <math>, is aria-hidden and katex-html)
    if (node.attrs['aria-hidden'] === 'true' || hasClass(node, /(?:^|\s)(?:anchor|katex-html)(?:\s|$)/)) return '';
    if (tag === 'math') return this.math(node, ctx);
    if (DROP.has(tag)) return '';
    const st = styled(node);
    if (st.ignore) return '';
    if (tag === 'br') return ctx.heading ? ' ' : BR;
    if (tag === 'img') return this.image(node, ctx);
    if (tag === 'a') return this.link(node, ctx);
    if (BLOCK.has(tag)) {
      // a block where only a line may go (a heading, a table cell): its lines, kept apart
      const sep = ctx.heading ? ' ' : BR;
      const inner = tag === 'pre' ? this.code(preText(node), ctx) : this.inline(node.children, ctx);
      return sep + inner + sep;
    }
    if (ctx.code) return this.inline(node.children, ctx);
    const code = tag === 'code' || tag === 'tt' || tag === 'samp' || (st.code && !ctx.code);
    if (code) {
      const t = preText(node);
      return t.trim() ? this.code(t, ctx) : t;
    }
    if (tag === 'sup' || tag === 'sub' || tag === 'kbd') {
      const inner = this.inline(node.children, ctx);
      if (!inner.trim()) return inner;
      this.formatted = true;
      return this.keep(`<${tag}>`) + inner + this.keep(`</${tag}>`);
    }
    const bold = st.bold ?? (tag === 'b' || tag === 'strong');
    const italic = st.italic ?? (tag === 'i' || tag === 'em' || tag === 'cite' || tag === 'dfn' || tag === 'var');
    const strike = st.strike ?? (tag === 's' || tag === 'del' || tag === 'strike');
    let marks = '';
    const sub = { ...ctx };
    if (strike && !ctx.strike) { marks += '~~'; sub.strike = true; }
    if (bold && !ctx.bold && !ctx.heading) { marks += '**'; sub.bold = true; }
    if (italic && !ctx.italic) { marks += '*'; sub.italic = true; }
    // a style may also turn emphasis off inside it (Google Docs' wrapper: <b style="font-weight:normal">)
    if (st.bold === false) sub.bold = sub.bold && !!ctx.bold;
    const inner = this.inline(node.children, sub);
    return marks ? this.wrap(inner, marks) : inner;
  }

  /** A formula, inline: `$tex$` (display maths too, where only a line may go). */
  math(node, ctx) {
    const tex = mathTex(node);
    if (!tex) return '';
    this.formatted = true;
    const md = mathMarkdown(tex, false, this.deck);
    return this.keep(ctx.table ? md.replace(/\|/g, '\\|') : md);
  }

  /** `inner` between the markers, with its edge spaces outside them ("** x**" is not bold). */
  wrap(inner, marks) {
    const lead = inner.match(/^[\s\u0001]*/)[0];
    const rest = inner.slice(lead.length);
    const trail = rest.match(/[\s\u0001]*$/)[0];
    const core = rest.slice(0, rest.length - trail.length);
    if (!core) return inner;
    this.formatted = true;
    const close = [...marks.match(/~~|\*\*|\*/g)].reverse().join('');
    return lead + this.keep(marks) + core + this.keep(close) + trail;
  }

  code(text, ctx) {
    let t = text.replace(/\r?\n/g, ' ');
    if (ctx.table) t = t.replace(/\|/g, '\\|');
    const runs = t.match(/`+/g) || [];
    const fence = '`'.repeat(Math.max(0, ...runs.map((r) => r.length)) + 1);
    const pad = /^`|`$/.test(t) || (/^ .*[^ ].* $/.test(t)) ? ' ' : '';
    this.formatted = true;
    return this.keep(`${fence}${pad}${t}${pad}${fence}`);
  }

  link(node, ctx) {
    const href = (node.attrs.href || '').trim();
    const inner = this.inline(node.children, { ...ctx, link: true });
    if (!href || ctx.link || !safeUrl(href) || href.startsWith('#')) return inner;
    const text = this.restore(inner).trim();
    if (!text) return '';
    this.formatted = true;
    const plain = node.children.length === 1 && typeof node.children[0] === 'string' ? node.children[0].trim() : null;
    // a link that shows its own address: the address alone, which GitHub links by itself
    if (plain && (plain === href || plain + '/' === href) && /^https?:\/\/[^\s<>\\]+$/i.test(plain) && plain === noEntity(plain)) return this.keep(plain);
    const title = node.attrs.title ? ` "${noEntity(node.attrs.title.replace(/["\\]/g, '\\$&'))}"` : '';
    return this.keep('[') + inner + this.keep(`](${dest(href)}${title})`);
  }

  image(node, ctx) {
    const src = (node.attrs.src || '').trim();
    // the clipboard's own copies (a Word document's images, a page's inlined ones) go nowhere
    if (!src || /^(?:data|blob|file|cid):/i.test(src) || !safeUrl(src, true)) return '';
    this.formatted = true;
    const alt = noEntity((node.attrs.alt || '').replace(/\s+/g, ' ').trim().replace(/[\\[\]]/g, '\\$&'));
    const title = node.attrs.title ? ` "${noEntity(node.attrs.title.replace(/["\\]/g, '\\$&'))}"` : '';
    return this.keep(`![${ctx.table ? alt.replace(/\|/g, '\\|') : alt}](${dest(src)}${title})`);
  }

  /** A paragraph's inline Markdown, tidied: spaces collapsed, breaks, line starts escaped. */
  para(s) {
    s = s.replace(/[ \t]+/g, ' ')
      .replace(/ *\u0001 */g, BR)
      .replace(/^[ \u0001]+|[ \u0001]+$/g, '')
      .replace(/\u0001{2,}/g, '\n\n')
      .replace(/\u0001/g, '\\\n');
    return s.split('\n').map((l) => escapeLineStart(l.trim())).join('\n');
  }

  // ---- blocks

  /** The blocks of `nodes`: [{kind, md}], md without blank lines around it. */
  blocks(nodes, ctx) {
    const out = [];
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const p = this.para(this.inline(run, ctx));
      run = [];
      if (p) out.push(...p.split(/\n\n+/).map((md) => ({ kind: 'p', md })));
    };
    for (let k = 0; k < nodes.length; k++) {
      const c = nodes[k];
      if (typeof c !== 'string' && isWordListItem(c)) {
        flush();
        const items = [];
        const id = wordListId(c);
        while (k < nodes.length && (wordListId(nodes[k]) === id || (typeof nodes[k] === 'string' && !nodes[k].trim()))) {
          if (typeof nodes[k] !== 'string') items.push(nodes[k]);
          k++;
        }
        k--;
        out.push({ kind: 'list', md: this.wordList(items, ctx) });
        continue;
      }
      if (typeof c !== 'string' && isDisplayMath(c)) {
        flush();
        const tex = mathTex(c);
        if (tex) {
          this.formatted = true;
          out.push({ kind: 'math', md: this.keep(mathMarkdown(tex, true, this.deck)) });
        }
        continue;
      }
      if (typeof c === 'string' || (!BLOCK.has(c.tag) && !hasBlock(c)) || DROP.has(c.tag)) {
        if (typeof c === 'string' || !DROP.has(c.tag) || c.tag === 'math') run.push(c);
        continue;
      }
      flush();
      out.push(...this.block(c, ctx));
    }
    flush();
    return out;
  }

  block(node, ctx) {
    const tag = node.tag;
    const st = styleOf(node);
    if (node.attrs['aria-hidden'] === 'true' || hasClass(node, /(?:^|\s)katex-html(?:\s|$)/)) return [];
    if (/^h[1-6]$/.test(tag)) {
      const t = this.para(this.inline(node.children, { ...ctx, line: true, heading: true }));
      if (!t) return [];
      this.formatted = true;
      return [{ kind: 'h', md: `${'#'.repeat(+tag[1])} ${t.replace(/\n/g, ' ')}` }];
    }
    if (tag === 'pre' || (st['white-space']?.startsWith('pre') && MONO.test(st['font-family'] || ''))) {
      const code = node.children.find((c) => typeof c !== 'string' && c.tag === 'code');
      if (tag !== 'pre') this.editorCopy = true;
      return [this.fence(preText(node), codeLang(node, code, ctx.parentNode))];
    }
    if (tag === 'blockquote') {
      const inner = this.restore(join(this.blocks(node.children, ctx)));
      if (!inner) return [];
      this.formatted = true;
      return [{ kind: 'quote', md: inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') }];
    }
    if (tag === 'ul' || tag === 'ol' || tag === 'menu' || tag === 'dir') return [this.list(node, ctx)];
    if (tag === 'li') return [this.list(el('ul', {}), ctx, [node])];
    if (tag === 'table') return this.table(node, ctx);
    if (tag === 'hr') { this.formatted = true; return [{ kind: 'hr', md: '---' }]; }
    if (tag === 'dt') {
      const t = this.para(this.inline(node.children, { ...ctx, bold: true }));
      if (!t) return [];
      this.formatted = true;
      return [{ kind: 'p', md: `**${t}**` }];
    }
    // a container: its blocks (GitHub's <div class="highlight-source-js"> names its <pre>'s language)
    return this.blocks(node.children, { ...ctx, parentNode: node });
  }

  fence(text, lang) {
    const body = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
    const runs = body.match(/^[ \t]*`{3,}/gm) || [];
    const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.trim().length + 1)));
    this.formatted = true;
    return { kind: 'code', md: this.keep(`${fence}${lang}\n${body}\n${fence}`) };
  }

  /** A list's items; a list straight inside a list (Google Docs nests so) belongs to the item above. */
  list(node, ctx, given = null) {
    this.formatted = true;
    const ordered = node.tag === 'ol';
    const start = parseInt(node.attrs.start, 10);
    let n = Number.isFinite(start) && start >= 0 ? start : 1;
    const items = given || [];
    if (!given) {
      for (const c of node.children) {
        if (typeof c === 'string') {
          if (c.trim() && items.length) items[items.length - 1] = { ...items.at(-1), children: [...items.at(-1).children, c] };
          continue;
        }
        if (c.tag === 'li') items.push(c);
        else if (items.length) items[items.length - 1] = { ...items.at(-1), children: [...items.at(-1).children, c] };
        else items.push({ tag: 'li', attrs: {}, children: [c] });
      }
    }
    const out = [];
    for (const li of items) {
      const task = taskState(li);
      const blocks = this.blocks(li.children, ctx);
      const marker = ordered ? `${n++}. ` : '- ';
      const box = task === null ? '' : task ? '[x] ' : '[ ] ';
      if (!blocks.length) { out.push((marker + box).trimEnd()); continue; }
      const pad = ' '.repeat(marker.length);
      let body = '';
      blocks.forEach((b, k) => {
        if (k) body += b.kind === 'list' && blocks[k - 1].kind !== 'list' ? '\n' : '\n\n';
        body += this.restore(b.md);
      });
      out.push(marker + box + body.split('\n').map((l, k) => (k && l ? pad + l : l)).join('\n'));
    }
    return { kind: 'list', md: out.join('\n') };
  }

  /** Word's lists: paragraphs with `mso-list: l0 level2` and a marker in an mso-list:Ignore span. */
  wordList(items, ctx) {
    this.formatted = true;
    const stack = []; // {level, col}
    const counts = new Map();
    const lines = [];
    for (const p of items) {
      const level = +(styleOf(p)['mso-list']?.match(/level(\d+)/)?.[1] || 1);
      const mark = ignoredText(p).trim();
      const ordered = /^(?:\d+|[a-z]|[ivxlc]+)[.)]$/i.test(mark);
      while (stack.length && stack.at(-1).level >= level) stack.pop();
      for (const k of [...counts.keys()]) if (k > level) counts.delete(k);
      const num = (counts.get(level) || 0) + 1;
      counts.set(level, num);
      const ind = stack.length ? stack.at(-1).col : 0;
      const marker = ordered ? `${num}. ` : '- ';
      const t = this.para(this.inline(p.children, ctx)).replace(/\n/g, ' ');
      lines.push(' '.repeat(ind) + marker + t);
      stack.push({ level, col: ind + marker.length });
    }
    return lines.join('\n');
  }

  table(node, ctx) {
    const rows = [];
    const caption = [];
    const walk = (n) => {
      for (const c of n.children) {
        if (typeof c === 'string') continue;
        if (c.tag === 'tr') rows.push(c);
        else if (c.tag === 'caption') caption.push(c);
        else if (c.tag === 'thead' || c.tag === 'tbody' || c.tag === 'tfoot') walk(c);
      }
    };
    walk(node);
    const out = caption.flatMap((c) => this.blocks(c.children, ctx));
    if (!rows.length) return out;
    const cellCtx = { ...ctx, table: true };
    const grid = rows.map((tr) => {
      const cells = [];
      for (const c of tr.children) {
        if (typeof c === 'string' || (c.tag !== 'td' && c.tag !== 'th')) continue;
        const t = this.inline(c.children, cellCtx).replace(/[ \t]+/g, ' ').replace(/ *\u0001 */g, BR)
          .replace(/^[ \u0001]+|[ \u0001]+$/g, '').replace(/\u0001+/g, '<br>');
        cells.push({ text: t, node: c });
        for (let k = 1; k < Math.min(+c.attrs.colspan || 1, 50); k++) cells.push({ text: '', node: c });
      }
      return cells;
    });
    const cols = Math.max(...grid.map((r) => r.length));
    if (!cols) return out;
    const align = [];
    for (let k = 0; k < cols; k++) {
      const c = grid[0][k]?.node;
      const a = c ? (c.attrs.align || styleOf(c)['text-align'] || '').toLowerCase() : '';
      align.push(a === 'center' ? 'center' : a === 'right' ? 'right' : '');
    }
    this.formatted = true;
    // the cells hold placeholders: padded once they are restored
    const restored = grid.map((r) => Array.from({ length: cols }, (_, k) => this.restore(r[k]?.text || '')));
    out.push({ kind: 'table', md: this.keep(formatRows(restored, align)) });
    return out;
  }
}

/**
 * A link or image destination GitHub reads in one piece, and as it is: Markdown would decode
 * an entity in it (`&lt;`) and a backslash escape (`\_`).
 */
const dest = (url) => noEntity(url.replace(/[ ()<>\\]/g, (c) => ({ ' ': '%20', '(': '%28', ')': '%29', '<': '%3C', '>': '%3E', '\\': '\\\\' })[c]));

/** Text in which Markdown would read `&lt;` (and the like) as an entity, kept as it is. */
const noEntity = (s) => s.replace(/&(?=#?[a-zA-Z0-9]+;)/g, '\\&');

/** Escapes what would make a line a heading, quote, list item, rule or setext underline. */
function escapeLineStart(l) {
  return l
    .replace(/^(#{1,6})(?=[ \t]|$)/, '\\$1')
    .replace(/^>/, '\\>')
    .replace(/^([-+])(?=[ \t]|$)/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=[ \t]|$)/, '$1\\$2')
    .replace(/^(=+|-+)([ \t]*)$/, '\\$1$2');
}

const join = (blocks) => {
  let s = '';
  blocks.forEach((b, k) => {
    if (k) s += '\n\n';
    s += b.md;
  });
  return s;
};

/** null, or whether a list item is a ticked task (a checkbox first in it, or GDocs' aria-checked). */
function taskState(li) {
  if (li.attrs?.role === 'checkbox' || 'aria-checked' in (li.attrs || {})) return li.attrs['aria-checked'] === 'true';
  // the first thing in the item, perhaps inside a <p> or <label>
  let n = li;
  for (let d = 0; d < 4 && n; d++) {
    const first = n.children.find((c) => typeof c !== 'string' || c.trim());
    if (!first || typeof first === 'string') return null;
    if (first.tag === 'input' && (first.attrs.type || '').toLowerCase() === 'checkbox') return 'checked' in first.attrs;
    n = first;
  }
  return null;
}

const wordListId = (n) => (typeof n !== 'string' && n.tag === 'p' && (n.attrs.style || '').match(/mso-list:\s*(l\d+)/i)?.[1]) || null;
const isWordListItem = (n) => !!wordListId(n);

function ignoredText(n) {
  let s = '';
  for (const c of n.children) {
    if (typeof c === 'string') continue;
    if (styled(c).ignore) s += textOf(c);
    else s += ignoredText(c);
  }
  return s;
}

const textOf = (n) => (typeof n === 'string' ? n : n.children.map(textOf).join(''));

// ---------------------------------------------------------------- maths

const isDisplayMath = (n) => n.tag === 'math' && (n.attrs.display || '').toLowerCase() === 'block'
  && n.attrs['aria-hidden'] !== 'true';

const TEX_ENCODING = /^(?:application\/x-tex|text\/x-tex|tex|latex)$/i;

/**
 * The TeX of a <math>: its TeX annotation's (`<semantics>…<annotation
 * encoding="application/x-tex">`), else, for MathML without one, its text.
 */
function mathTex(node) {
  const find = (n) => {
    for (const c of n.children) {
      if (typeof c === 'string') continue;
      if (c.tag === 'annotation' && TEX_ENCODING.test((c.attrs.encoding || '').trim())) return textOf(c);
      const t = find(c);
      if (t !== null) return t;
    }
    return null;
  };
  const tex = find(node);
  if (tex !== null) return unwrapStyle(tex.trim());
  const text = (n) => (typeof n === 'string' ? n : n.tag === 'annotation' || n.tag === 'annotation-xml' ? '' : n.children.map(text).join(''));
  return text(node).replace(/\s+/g, ' ').trim();
}

/** Wikipedia's TeX is `{\displaystyle …}` (or \textstyle): the … */
function unwrapStyle(tex) {
  const m = tex.match(/^\{\\(?:display|text)style(?![a-zA-Z])\s*/);
  if (!m || !tex.endsWith('}')) return tex;
  let depth = 0;
  for (let k = 0; k < tex.length; k++) {
    const c = tex[k];
    if (c === '\\') { k++; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0 && k < tex.length - 1) return tex; // {…}…{…}: not one group
  }
  return depth === 0 ? tex.slice(m[0].length, -1).trim() : tex;
}

/**
 * TeX as Markdown maths: `$tex$` inline, `$$` lines around it for display. In Markdown, TeX that
 * `$…$` cannot hold (a `$` in it, a `\` last) is `` $`…`$ `` (GitHub's other spelling), and
 * display TeX with `$$` in it a math fence; a deck (jimbeamer) has `$…$` only. The TeX is
 * not escaped: maths is not Markdown.
 */
export function mathMarkdown(tex, display = false, deck = false) {
  tex = String(tex).replace(/\r\n?/g, '\n').trim();
  if (display) {
    tex = tex.replace(/\n[ \t]*(?=\n)/g, ''); // a blank line would end the maths
    if (deck || !tex.includes('$$')) return `$$\n${tex}\n$$`;
    const runs = tex.match(/^[ \t]*`{3,}/gm) || [];
    const fence = '`'.repeat(Math.max(3, ...runs.map((r) => r.trim().length + 1)));
    return `${fence}math\n${tex}\n${fence}`;
  }
  // on one line: TeX's comments (to the end of a line) go first
  if (tex.includes('\n')) tex = tex.replace(/((?:^|[^\\])(?:\\\\)*)%.*$/gm, '$1').replace(/\s+/g, ' ').trim();
  if (deck || !(tex.includes('$') || tex.endsWith('\\'))) return `$${tex}$`;
  const ticks = '`'.repeat(Math.max(0, ...(tex.match(/`+/g) || []).map((r) => r.length)) + 1);
  const pad = tex.startsWith('`') || tex.endsWith('`') ? ' ' : '';
  return `$${ticks}${pad}${tex}${pad}${ticks}$`;
}

/**
 * `html` as Markdown, and whether it has formatting at all (if not, a plain paste does as
 * well): {markdown, formatted}. `deck`: for a jimbeamer deck (whose maths is `$…$` only).
 */
export function convertHtml(html, { deck = false } = {}) {
  const w = new Writer(deck);
  const root = parseHtml(html);
  const blocks = w.blocks(root.children, {});
  const md = w.restore(join(blocks));
  // text copied from a code editor (VS Code: a <div> in a monospace font, white-space: pre)
  // is code already: pasted as it is, not fenced
  const codeOnly = w.editorCopy && blocks.length === 1 && blocks[0].kind === 'code';
  return { markdown: md.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim(), formatted: w.formatted && !codeOnly };
}

/** `html` as Markdown. */
export const htmlToMarkdown = (html) => convertHtml(html).markdown;

const norm = (s) => s.replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n+/g, '\n').trim();

/**
 * What to paste for a clipboard holding `html` and `plain`: the Markdown, or null when the
 * plain text does as well (the HTML is only text, or comes to the same). `opts`: convertHtml's.
 */
export function markdownToPaste(html, plain = '', opts = {}) {
  if (!html || !/<[a-zA-Z]/.test(html)) return null;
  let r;
  try { r = convertHtml(html, opts); } catch { return null; }
  if (!r.formatted || !r.markdown) return null;
  if (norm(r.markdown) === norm(plain)) return null;
  return r.markdown;
}
