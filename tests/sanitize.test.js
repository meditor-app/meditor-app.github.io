import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, sanitizeHtml, sanitizeGithubHtml } from '../src/markdown.js';
import { VECTORS, LATEX_VECTORS, LATEX_INCLUDE_VECTORS, TIKZ_VECTORS, withoutOwnMath, withoutOwnSvg } from './xss-vectors.js';
import { renderLatex } from '../src/latex.js';
import * as tikz from '../src/tikz.js';

// What the renderer may emit. Its output is canonical: every tag is rebuilt by the
// sanitiser or written by the renderer itself, so a strict tokenizer is enough to read it.
const TAGS = new Set(('a abbr b bdi bdo blockquote br caption cite code col colgroup dd del details dfn div dl dt em '
  + 'figcaption figure h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p picture pre q rp rt ruby s samp '
  + 'section small source span strike strong sub summary sup table tbody td tfoot th thead tr tt u ul var wbr '
  + 'svg path').split(' '));
const ATTRS = new Set(('abbr align alt border cite class colspan datetime dir height href hreflang id lang media '
  + 'name open rowspan scope span src srcset start summary title type valign width checked disabled reversed '
  + 'viewbox d fill aria-hidden aria-label role data-line data-path rel target').split(' '));
// what a LaTeX file's page has as well (src/latex.js): sizes (preview.js checks them again) and
// the paths an image may be at; an included file's block, its file and line
const LATEX_ATTRS = new Set(['data-jb-width', 'data-jb-height', 'data-ltx-try', 'data-file', 'data-file-line']);
const TAG = /^<\/?([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:="[^"<>]*")?)*)\s*\/?>/;
const ATTR = /\s+([a-z-]+)(?:="([^"]*)")?/g;

const unescape = (v) => v.replace(/&(amp|quot|lt|gt|#\d+|#x[0-9a-f]+);/gi, (_, e) => ({ amp: '&', quot: '"', lt: '<', gt: '>' })[e]
  ?? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

/** Every problem with `html` as page content; [] when it is safe. */
function problems(html, more = new Set()) {
  const out = [];
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', i + 1)) {
    const m = html.slice(i).match(TAG);
    if (!m) { out.push(`stray "<" at ${i}: ${html.slice(i, i + 40)}`); continue; }
    if (!TAGS.has(m[1])) out.push(`tag <${m[1]}>`);
    for (const [, name, raw = ''] of m[2].matchAll(ATTR)) {
      if (!ATTRS.has(name) && !more.has(name)) out.push(`attribute ${name} on <${m[1]}>`);
      const value = unescape(raw);
      if (['href', 'src', 'cite', 'srcset', 'data-ltx-try'].includes(name)) {
        for (const url of name === 'srcset' ? value.split(',') : name === 'data-ltx-try' ? value.split('|') : [value]) {
          const u = url.replace(/[\u0000- \u007f]/g, '').toLowerCase();
          if (/^(javascript|vbscript|file):/.test(u) || (u.startsWith('data:') && !/^data:image\/(png|gif|jpe?g|webp|avif|bmp)[;,]/.test(u))) {
            out.push(`${name}="${value}"`);
          }
        }
      }
    }
  }
  return out;
}

test('the checker itself notices unsafe output', () => {
  assert.notDeepEqual(problems('<img src="x" onerror="y">'), []);
  assert.notDeepEqual(problems('<a href="java&#9;script:x">'), []);
  assert.notDeepEqual(problems('<iframe>'), []);
  assert.notDeepEqual(problems('a <b'), []);
  assert.deepEqual(problems('<p class="x">a &lt; b</p>'), []);
});

for (const v of VECTORS) {
  test(`neutralised: ${JSON.stringify(v).slice(0, 70)}`, () => {
    // (the maths the renderer writes is checked on its own: raw MathML is not allowed)
    const { rest, wrong } = withoutOwnMath(renderMarkdown(v));
    assert.deepEqual([...problems(rest), ...wrong], [], renderMarkdown(v));
    assert.deepEqual(problems(sanitizeHtml(v)), [], sanitizeHtml(v));
    // and as GitHub's renderer's HTML, its maths typeset here
    const gh = withoutOwnMath(sanitizeGithubHtml(v));
    assert.deepEqual([...problems(gh.rest), ...gh.wrong], [], sanitizeGithubHtml(v));
  });
}

const latexCases = [
  ...LATEX_VECTORS.map((v) => [v, () => renderLatex(v)]),
  ...LATEX_INCLUDE_VECTORS.map((v) => [v, () => renderLatex(v.text, { files: v.files, path: v.path ?? 'docs/main.tex' })]),
  // TikZ pictures, drawn (tikz.js) and not (their placeholders), and from a file \input
  ...TIKZ_VECTORS.map((v) => [v, () => renderLatex(v, { tikz })]),
  ...TIKZ_VECTORS.map((v) => [`${v} (no tikz.js)`, () => renderLatex(v)]),
  ['TikZ from an \\input', () => renderLatex(String.raw`\begin{figure}\input{"><img src=x onerror=__xss()>}\end{figure}`, {
    tikz, files: { '"><img src=x onerror=__xss()>.tex': TIKZ_VECTORS.join('\n') }, path: 'main.tex' })],
];
for (const [v, render] of latexCases) {
  test(`neutralised in LaTeX: ${JSON.stringify(v).slice(0, 70)}`, () => {
    // (built from escaped text by src/latex.js: never markup of the document's)
    const html = render();
    // (the pictures and the maths the page drew are checked on their own)
    const svg = withoutOwnSvg(html);
    const { rest, wrong } = withoutOwnMath(svg.rest);
    wrong.push(...svg.wrong);
    assert.deepEqual([...problems(rest, LATEX_ATTRS), ...wrong], [], html);
    assert.doesNotMatch(rest, /<(?:script|img src="x")|\bon[a-z]+="/i, html);
    // a size is a length the page allows (preview.js reads it again), never anything else
    for (const m of rest.matchAll(/data-jb-(?:width|height)="([^"]*)"/g)) assert.match(m[1], /^\d+(?:\.\d+)?(?:%|em)$/, html);
    // classes are latex.js's own (and the highlighter's), never the document's or the page's
    for (const m of rest.matchAll(/ class="([^"]*)"/g)) {
      for (const c of m[1].split(' ')) assert.match(c, /^(?:ltx-[\w-]+|math(?:-inline|-display)?|pl-[a-z0-9-]+|language-[\w+#.-]+)$/, html);
    }
    // ids are prefixed as the sanitiser prefixes the document's (they cannot be the page's)
    for (const m of rest.matchAll(/ id="([^"]*)"/g)) assert.ok(m[1].startsWith('user-content-'), m[1]);
  });
}

test('ids cannot collide with the page, classes cannot borrow its look', () => {
  const out = sanitizeHtml('<div id="status" name="commit" class="toast dlg markdown-alert pl-k">x</div>');
  assert.equal(out, '<div id="user-content-status" name="user-content-commit" class="markdown-alert pl-k">x</div>');
  assert.equal(sanitizeHtml('<h2 id="user-content-x">'), '<h2 id="user-content-x">');
});

test('TikZ: the pictures checked are drawn, and the picture checker notices what it must not allow', () => {
  const drawn = TIKZ_VECTORS.filter((v) => /<svg class="ltx-tikz/.test(renderLatex(v, { tikz })));
  assert.ok(drawn.length >= TIKZ_VECTORS.length - 1, `${drawn.length} of ${TIKZ_VECTORS.length} drawn`);
  assert.notDeepEqual(withoutOwnSvg('<svg class="ltx-tikz"><path d="M0 0" onload="x"/></svg>').wrong, []);
  assert.notDeepEqual(withoutOwnSvg('<svg class="ltx-tikz"><a href="x"></a></svg>').wrong, []);
  assert.notDeepEqual(withoutOwnSvg('<svg class="ltx-tikz"><path fill="url(javascript:x)"/></svg>').wrong, []);
  assert.notDeepEqual(withoutOwnSvg('<svg class="ltx-tikz"><path class="toast"/></svg>').wrong, []);
  assert.deepEqual(withoutOwnSvg('<svg class="ltx-tikz" viewbox="0 0 1 1"><path d="M0 0L1 -1.5Z" stroke="currentColor"/></svg>'), { rest: '', wrong: [] });
});
