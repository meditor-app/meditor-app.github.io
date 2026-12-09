import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { exportCss, exportTitle, exportBody, standaloneHtml, exportFileName } from '../src/export.js';
import { renderMarkdown, sanitizeHtml } from '../src/markdown.js';
import { VECTORS as XSS_VECTORS } from './xss-vectors.js';

// (the page's three sheets, as src/ui/download.js reads them)
const appCss = ['app.css', 'deck.css', 'print.css'].map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')).join('\n');

test('exportCss: the rendered page\'s rules from app.css, light colours, dark ones for a dark system', () => {
  const css = exportCss(appCss);
  // the rendered page, the slides, the colours and fonts they use
  for (const s of ['.markdown-body {', '.markdown-body pre {', '.markdown-body .pl-k', '.markdown-body .alert-note',
    '.markdown-body .math-display', '.markdown-body .task-list-item-checkbox', '.markdown-body .jb-frame {', '.jb-deck.jb-ar-169 {',
    '.markdown-body math {', '.markdown-body math mtd.tex-left']) {
    assert.ok(css.includes(s), `missing ${s}`);
  }
  // (not the maths font, which the page's policy would not load: the reader's own maths font)
  assert.doesNotMatch(css, /@font-face|woff2/);
  assert.match(css, /\.markdown-body math \{ font-family: 'Latin Modern Math', math;/);
  const roots = [...css.matchAll(/:root \{([^}]*)\}/g)].map((m) => m[1]);
  assert.equal(roots.length, 3, 'the light :root, the dark one, and the light one again for print');
  // printing, as the editor prints the rendered page: light, decks landscape, documents portrait
  assert.match(css, /@media print \{\s*:root \{ color-scheme: light; --paper: #dde4e9/);
  assert.ok(css.lastIndexOf('@media print') > css.lastIndexOf('prefers-color-scheme'), 'print after the dark colours');
  assert.match(css, /\.markdown-body \.jb-deck \{ page: deck;/);
  assert.match(css, /@page deck \{ size: landscape;/);
  assert.match(css, /@page article \{ size: portrait;/);
  assert.match(roots[0], /--paper: #dde4e9/);
  assert.match(roots[0], /--sans:/);
  assert.match(roots[0], /color-scheme: light dark/);
  assert.match(css, /@media \(prefers-color-scheme: dark\) \{\s*:root \{[^}]*--paper: #202c35/);
  // nothing of the editor: its layout, toolbar, dialogs, the theme button's choice, print
  for (const s of ['.toolbar', '.masthead', '.files', '.dlg', '.srchltext', 'data-theme', 'max-width: 900px', 'pointer: coarse', '.menu {']) {
    assert.ok(!css.includes(s), `has ${s}`);
  }
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
  // rules with several selectors keep only the page's
  assert.ok(!/(?:^|,)\s*\.(?:tree|pane)\b/m.test(css));
});

test('exportTitle: the first heading, else the fallback', () => {
  const html = renderMarkdown('Intro\n\n## The *real* title &amp; more\n\n# Later');
  assert.equal(exportTitle(html, 'x'), 'The real title & more');
  assert.equal(exportTitle('<p>none</p>', 'notes'), 'notes');
  assert.equal(exportTitle('<h1><a class="anchor" href="#">#</a></h1>', 'notes'), 'notes');
});

test('exportBody: no editor attributes or controls; links and images mapped; anchors to the prefixed ids', () => {
  const md = '# Top\n\n[up](#top) [ext](https://x.y/) [doc](other.md) ![i](pic.png) ![p](https://img.y/a.png)\n\n- [x] done\n\n```mermaid\ngraph TD\n```\n';
  const html = renderMarkdown(md, {
    resolveLink: (u) => (u === 'other.md' ? '#repo=o/r&ref=main&path=other.md' : u),
    resolveImage: (u) => (u === 'pic.png' ? { src: 'blob:http://x/1', path: 'pic.png' } : { src: u }),
  }).replace('src="blob:http://x/1"', 'src="blob:http://x/1" data-path="pic.png"');
  const out = exportBody(html, {
    link: (h) => (h.startsWith('#repo=') ? 'https://github.com/o/r/blob/main/other.md' : h),
    image: (src, path) => (path === 'pic.png' ? 'data:image/png;base64,AAAA' : src),
  });
  assert.ok(!/data-(line|path)/.test(out), out);
  assert.match(out, /<a href="#user-content-top">up<\/a>/);
  assert.match(out, /<a href="https:\/\/github.com\/o\/r\/blob\/main\/other.md">doc<\/a>/);
  assert.match(out, /<img src="data:image\/png;base64,AAAA" alt="i"/);
  assert.match(out, /<img src="https:\/\/img.y\/a.png" alt="p"/);
  assert.match(out, /<input type="checkbox" class="task-list-item-checkbox" checked disabled>/);
  assert.ok(!out.includes('<button') && !out.includes('mermaid-note'), 'the renderer switch is left out');
  assert.match(out, /<div class="mermaid-source"><pre lang="mermaid"><code class="language-mermaid">graph TD/);
  // an image or link the map drops loses the attribute
  assert.match(exportBody('<img src="blob:x" alt="a">', { image: () => null }), /^<img alt="a">$/);
  assert.equal(exportBody('<a href="&quot;x">y</a>', { link: (h) => h + '&<' }), '<a href="&quot;x&amp;&lt;">y</a>');
});

test('standaloneHtml: a whole page, with no scripts', () => {
  const page = standaloneHtml({ title: 'A <b> & "c"', body: '<p>hi</p>', css: 'p { color: red; }\n' });
  assert.match(page, /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">/);
  assert.match(page, /<title>A &lt;b&gt; &amp; &quot;c&quot;<\/title>/);
  assert.match(page, /<style>\np \{ color: red; \}\n<\/style>/);
  assert.match(page, /<article class="markdown-body">\n<p>hi<\/p>\n<\/article>/);
  assert.match(page, /Content-Security-Policy" content="default-src 'none'; img-src \* data:; style-src 'unsafe-inline'"/);
  assert.ok(!/<script/i.test(page));
});

test('the exported page of a hostile document has no script either', () => {
  // every tag's attributes, as a browser reads them (values are quoted, with no raw quotes)
  const attrs = (html) => [...html.matchAll(/<[a-zA-Z][\w-]*((?:\s+[^\s"'>/=]+(?:="[^"]*")?)*)\s*\/?>/g)]
    .flatMap((m) => [...m[1].matchAll(/([^\s"'>/=]+)(?:="([^"]*)")?/g)].map((a) => [a[1].toLowerCase(), a[2] ?? '']));
  for (const v of XSS_VECTORS) {
    for (const body of [exportBody(renderMarkdown(v)), exportBody(sanitizeHtml(v))]) {
      assert.ok(!/<(?:script|iframe|object|embed|style)\b/i.test(body), v);
      for (const [k, val] of attrs(body)) {
        assert.ok(!k.startsWith('on') && k !== 'style', `${v}: ${k}`);
        if (k === 'href' || k === 'src') assert.ok(!/^\s*(?:javascript|vbscript):/i.test(val.replace(/&[^;]*;|[\s\0]/g, '')), `${v}: ${k}=${val}`);
      }
    }
  }
});

test('exportFileName', () => {
  assert.equal(exportFileName('README.md'), 'README.html');
  assert.equal(exportFileName('notes.v2.markdown'), 'notes.v2.html');
  assert.equal(exportFileName('Makefile'), 'Makefile.html');
  assert.equal(exportFileName(''), 'document.html');
});
