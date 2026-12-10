// Download and export: the file as it is, its rendered page as a web page, or printed.

import { parseFragment, githubUrl, basename } from '../links.js';
import { shortcutText } from '../find.js';
import { suggestedName } from '../localfile.js';
import { $, IS_MAC, PIXEL, state, status } from './context.js';
import { report } from './errors.js';
import { active, isMdDoc, hasPreview, isDeckDoc, src, local } from './document.js';
import { forgetLocal, hasSavePicker, saveAs } from './localfiles.js';
import { openMenu } from './menus.js';
import { renderPreview } from './preview.js';

// ---------------------------------------------------------------- download, export: web page, print

export function download() {
  const name = suggestedName({ local: state.loc ? null : local, path: state.loc?.path, deck: isDeckDoc() });
  const blob = new Blob([src().value], { type: `${isMdDoc() ? 'text/markdown' : 'text/plain'};charset=utf-8` });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function onDownloadClick(e) {
  const md = isMdDoc();
  const items = [{ label: md ? 'Markdown (.md)' : 'the file', title: 'the source, as it is, into your downloads', run: download }];
  // where the browser has it, a file of one's choosing (and, for the scratchpad, kept as its file)
  if (hasSavePicker()) {
    items.push({
      label: 'save as…',
      title: state.loc ? 'save a copy of this file on this computer, where you choose'
        : shortcutText('save the scratchpad as a file on this computer, where you choose: Ctrl+S then saves it there', IS_MAC),
      run: saveAs,
    });
  }
  if (hasPreview()) {
    items.push(
      { label: 'web page (.html)', title: 'the rendered page as one HTML file, images included, to open in any browser', run: exportPage },
      { label: 'print or PDF…', title: 'print the rendered page, or save it as a PDF (in the print dialog)', run: printPage },
    );
  }
  if (active.kind === 'scratch' && local) {
    items.push({ label: `forget ${local.name}`, title: `the scratchpad keeps its text, but is no longer ${local.name}’s (nor saves to it)`, run: forgetLocal });
  }
  if (items.length === 1) {
    download();
    return;
  }
  openMenu($('download'), items, e.detail === 0);
}

/** The rendered page downloaded as a web page (or the status line says why not). */
export function exportPage() {
  return exportHtml().catch((err) => status(`Could not export the page: ${report(err, 'exporting the page').message}`, 'warn'));
}

/** The preview, rendered from the text as it is now. */
async function renderedNow() {
  if ($('preview').dataset.rendered !== src().value) await renderPreview(true);
}

const blobToDataUrl = (blob) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => fail(r.error);
  r.readAsDataURL(blob);
});

/**
 * Downloads the rendered page as one .html file (export.js): links into the repository go to
 * github.com, images of a private repository and pasted ones not yet committed are put into
 * the file itself (data: URLs), a public repository's are its raw.githubusercontent.com URLs.
 */
async function exportHtml() {
  await renderedNow();
  const out = $('preview');
  const loc = state.loc;
  const name = loc ? basename(loc.path) : local?.name ?? 'scratchpad.md';
  status('Making the web page…');
  // (export.js is loaded the first time a page is exported; the styles are the page's
  // sheets, read as one, in their order: app.css, deck.css, latex.css, print.css)
  const sheet = (f) => fetch(`src/${f}`).then((r) => (r.ok ? r.text() : '')).catch(() => '');
  const [{ exportCss, exportTitle, exportBody, standaloneHtml, exportFileName }, ...sheets] = await Promise.all([
    import('../export.js'), sheet('app.css'), sheet('deck.css'), sheet('latex.css'), sheet('print.css'),
  ]);
  const css = sheets.join('\n');
  const data = new Map();
  const jobs = [];
  for (const img of out.querySelectorAll('img')) {
    const s = img.getAttribute('src') || '';
    const path = img.dataset.path;
    if (path && loc && !data.has(`path:${path}`)) {
      data.set(`path:${path}`, null);
      jobs.push([`path:${path}`, () => state.gh.getRaw(loc.owner, loc.name, path, loc.ref)]);
    } else if (s.startsWith('blob:') && !data.has(s)) {
      const pending = [...state.pending.values()].find((p) => p.url === s);
      data.set(s, null);
      if (pending) jobs.push([s, async () => pending.blob]);
    }
  }
  let missing = 0;
  await Promise.all(jobs.map(async ([k, get]) => {
    try { data.set(k, await blobToDataUrl(await get())); } catch { missing++; }
  }));
  const body = exportBody(out.innerHTML, {
    link: (href) => {
      if (!href.startsWith('#repo=')) return href;
      const to = parseFragment(href);
      return to ? githubUrl(to, to.path || '', to.path ? 'blob' : 'tree') : null;
    },
    // (a relative image left, as in the scratchpad, is one of this site's: its full address)
    image: (src, path) => data.get(path ? `path:${path}` : src) || (src.startsWith('blob:') || src === PIXEL ? null : new URL(src, document.baseURI).href),
  });
  const html = standaloneHtml({ title: exportTitle(out.innerHTML, name.replace(/\.[^.]*$/, '')), body, css: exportCss(css) });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  a.download = exportFileName(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  status(missing
    ? `Saved ${a.download}; ${missing} image${missing === 1 ? '' : 's'} could not be fetched, and ${missing === 1 ? 'is' : 'are'} left out.`
    : `Saved ${a.download}: the rendered page, with no scripts.`, missing ? 'warn' : '');
}

/** Prints the rendered page alone (app.css, "print"): the browser's print dialog also saves PDFs. */
export async function printPage() {
  await renderedNow();
  print();
}
