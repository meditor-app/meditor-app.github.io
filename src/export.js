// Exporting the rendered page as a web page of its own: one .html file, to send to someone who
// does not use GitHub. Pure (no DOM), so it is tested headless; src/ui/download.js hands it the preview's
// HTML, app.css, and how to turn the editor's links and images into ones that work anywhere.
//
// The file has no scripts (its own policy forbids them, too), only the page's HTML (already
// sanitised: it is what the preview shows) and the rules of app.css that style the rendered
// page — `.markdown-body …` and the jimbeamer slides' `.jb-…` — with the light theme's
// colours, and the dark theme's for a reader whose system asks for it.

import { escapeHtml, decodeEntities } from './markdown.js';

/** Splits `css` into its top-level blocks: [{prelude, body}] (comments already removed). */
function blocksOf(css) {
  const out = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    const prelude = css.slice(i, open).trim();
    let depth = 1;
    let k = open + 1;
    let quote = '';
    for (; k < css.length && depth; k++) {
      const c = css[k];
      if (quote) { if (c === '\\') k++; else if (c === quote) quote = ''; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === '{') depth++;
      else if (c === '}') depth--;
    }
    out.push({ prelude: prelude.replace(/^[^{}]*;/, '').trim(), body: css.slice(open + 1, k - 1) });
    i = k;
  }
  return out;
}

/** A selector list's selectors (commas inside :is(…) do not split it). */
function selectors(prelude) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of prelude) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && !depth) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const PAGE_SELECTOR = /^(?:\.markdown-body\b|\.jb-[\w-]+(?:[.\s:>]|$))/;
const tidy = (body) => body.split(';').map((d) => d.trim()).filter(Boolean).join('; ');

/** The rules of `css` that style the rendered page; `dark`: the dark :root rule, as :root. */
function pick(css, dark = false) {
  const out = [];
  for (const { prelude, body } of blocksOf(css)) {
    if (prelude.startsWith('@media')) {
      // the dark colours, and printing; not the editor's layouts
      if (!/prefers-color-scheme:\s*dark/.test(prelude) && !/^@media\s+print\s*$/.test(prelude)) continue;
      const inner = pick(body, true);
      if (inner.length) out.push(`${prelude} {\n${inner.map((r) => '  ' + r).join('\n')}\n}`);
      continue;
    }
    // the shapes of the pages a deck and a jimbeamer document print on
    if (/^@page\s+[\w-]+$/.test(prelude)) {
      out.push(`${prelude} { ${tidy(body)} }`);
      continue;
    }
    if (prelude.startsWith('@')) continue;
    // (in print: the light colours, whatever the theme)
    if (prelude === ':root' || (dark && (prelude === ':root:not([data-theme="light"])' || prelude === ':root:is([data-theme], :not([data-theme]))'))) {
      // the colours (and fonts), not the page's other settings
      const decls = body.split(';').map((d) => d.trim()).filter((d) => d.startsWith('--') || d.startsWith('color-scheme'));
      if (decls.length) out.push(`:root { ${decls.join('; ')} }`);
      continue;
    }
    const keep = selectors(prelude).filter((s) => PAGE_SELECTOR.test(s));
    if (keep.length) out.push(`${keep.join(', ')} { ${tidy(body)} }`);
  }
  return out;
}

// what the page itself needs around the rendered HTML
const BASE = `html { background: var(--plate); }
body { margin: 0; background: var(--plate); color: var(--ink); }
.markdown-body { padding: 32px 24px 48px; }
.markdown-body .anchor { display: none; }
@media print {
  html, body { background: #fff; }
  .markdown-body { padding: 0; }
}`;

/** The CSS of an exported page: app.css's rules for the rendered page, and a few of its own. */
export function exportCss(appCss) {
  const css = String(appCss).replace(/\/\*[\s\S]*?\*\//g, '');
  return `${pick(css).join('\n')}\n${BASE}\n`;
}

/** The page's title: its first heading's text, else `fallback`. */
export function exportTitle(html, fallback = 'document') {
  const m = String(html).match(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/i);
  if (m) {
    const t = decodeEntities(m[2].replace(/<a\b[^>]*class="anchor"[^>]*>[\s\S]*?<\/a>/gi, '').replace(/<[^>]*>/g, ''))
      .replace(/\s+/g, ' ').trim();
    if (t) return t;
  }
  return fallback;
}

const TAG = /<([a-zA-Z][\w-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * The preview's HTML for a page of its own: links through `link(href)` and images through
 * `image(src, path)` (the repository path the preview loaded it from, if any); the editor's
 * own attributes (data-line…) and controls (the Mermaid note's renderer switch, a deck's
 * overlay stepper) left out, task boxes read-only; a deck's overlays all at once, as when not
 * stepped through (the classes stepping gives them left out).
 */
export function exportBody(html, { link = (h) => h, image = (s) => s } = {}) {
  const ids = new Set([...String(html).matchAll(/\sid="([^"]*)"/g)].map((m) => m[1]));
  return String(html)
    .replace(/<p class="mermaid-note">[\s\S]*?<\/p>/g, '')
    .replace(/<button\b[\s\S]*?<\/button>/gi, '')
    .replace(/<div class="jb-stepper"[^>]*>[\s\S]*?<\/div>/g, '')
    .replace(TAG, (whole, name, attrs, self) => {
      const tag = name.toLowerCase();
      const list = [];
      let path = null;
      for (const a of attrs.matchAll(ATTR)) {
        const key = a[1].toLowerCase();
        const raw = a[2] ?? a[3] ?? a[4];
        if (key === 'data-path') path = decodeEntities(raw ?? '');
        list.push([key, raw]);
      }
      const out = [];
      for (const [key, raw] of list) {
        if (key.startsWith('data-')) continue;
        if (tag === 'input' && key === 'disabled') continue;
        let value = raw;
        if (raw !== undefined && key === 'class' && /\bjb-step-/.test(raw)) {
          value = raw.split(/\s+/).filter((c) => c && !c.startsWith('jb-step-')).join(' ');
          if (!value) continue;
        }
        if (raw !== undefined && tag === 'a' && key === 'href') {
          const href = decodeEntities(raw);
          // in the page's own anchors: the ids are prefixed, as on GitHub
          const local = href.startsWith('#') && !href.startsWith('#repo=') && ids.has(`user-content-${href.slice(1)}`);
          const to = local ? `#user-content-${href.slice(1)}` : link(href);
          if (to == null) continue;
          value = escapeHtml(to);
        } else if (raw !== undefined && tag === 'img' && key === 'src') {
          const to = image(decodeEntities(raw), path);
          if (to == null) continue;
          value = escapeHtml(to);
        }
        out.push(value === undefined ? key : `${key}="${value}"`);
      }
      if (tag === 'input') out.push('disabled');
      return `<${name}${out.map((a) => ' ' + a).join('')}${self ? ' /' : ''}>`;
    });
}

/** A whole page: the skeleton, the title, the styles, the body; no scripts. */
export function standaloneHtml({ title, body, css, lang = 'en' }) {
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src * data:; style-src 'unsafe-inline'">
<meta name="generator" content="meditor">
<title>${escapeHtml(title)}</title>
<style>
${css}</style>
</head>
<body>
<article class="markdown-body">
${body}
</article>
</body>
</html>
`;
}

/** The exported file's name: the document's, with .html for its extension. */
export function exportFileName(name) {
  const base = String(name || 'document').replace(/\.[^./]*$/, '') || 'document';
  return `${base}.html`;
}
