// The rendered page: renderPreview renders the open document into the preview panel (by
// meditor's renderer, jimbeamer's, or GitHub's), with the repository's links and images
// resolved.

import { renderMarkdown, sanitizeHtml, isExternalLink } from '../markdown.js';
import { MARKDOWN_EXT } from '../github.js';
import { formatFragment, resolveRef, githubUrl, rawUrl } from '../links.js';
import { renderDeck } from '../jimbeamer.js';
import { $, PIXEL, state, status } from './context.js';
import { isMdDoc, isDeckDoc, renderer, setRenderer, src } from './document.js';
import { renderTimer } from './editor.js';
import { notTextKey, notTextReason } from './navigation.js';
import { sync } from './scrollsync.js';

// ---------------------------------------------------------------- the preview

function resolveImage(url) {
  const loc = state.loc;
  if (!loc) return { src: url };
  const r = resolveRef(url, loc);
  if (r.kind !== 'repo') return { src: url };
  if (state.pending.has(r.path)) return { src: state.pending.get(r.path).url };
  if (state.repo && !state.repo.private) return { src: rawUrl(loc, r.path) };
  const key = `${loc.owner}/${loc.name}@${loc.ref}:${r.path}`;
  return { src: state.images.get(key) || PIXEL, path: r.path };
}

function resolveLink(url) {
  const loc = state.loc;
  if (!loc) return url;
  const r = resolveRef(url, loc);
  // above the repository's root: on github.com, never relative to the editor's page (#31)
  if (r.kind === 'outside') return r.url;
  if (r.kind !== 'repo') return url;
  // Markdown, and other text files of the repository, open here; the rest on GitHub
  if (MARKDOWN_EXT.test(r.path)) return formatFragment({ ...loc, path: r.path });
  const entry = state.tree?.entries.find((e) => e.path === r.path && e.type === 'file');
  if (entry && !notTextReason(r.path, entry.size, state.notText.get(notTextKey({ ...loc, path: r.path })))) {
    return formatFragment({ ...loc, path: r.path });
  }
  const isDir = state.tree?.entries.some((e) => e.type === 'dir' && e.path === r.path) || url.endsWith('/') || r.path === '';
  return githubUrl(loc, r.path, isDir ? 'tree' : 'blob') + (r.hash ? '#' + r.hash : '');
}

let renderSeq = 0;
export async function renderPreview(now = false) {
  clearTimeout(renderTimer);
  const text = src().value;
  const out = $('preview');
  const seq = ++renderSeq;
  if (!isMdDoc()) {
    // nothing to render (and a repository's HTML is never shown as a page): the panel is hidden
    out.replaceChildren();
    out.dataset.rendered = '';
    $('renderNote').textContent = '';
    sync.previewBlocks = null;
    return;
  }
  const by = renderer();
  if ($('renderer').value !== by) $('renderer').value = by; // the document's kind may have changed
  if (by === 'github') {
    if (!now && text === out.dataset.rendered) return;
    $('renderNote').textContent = 'rendering on GitHub…';
    try {
      const ctx = state.loc ? `${state.loc.owner}/${state.loc.name}` : undefined;
      const html = await state.gh.renderMarkdown(text, ctx);
      if (seq !== renderSeq) return;
      out.innerHTML = sanitizeHtml(html);
      fixRelative(out);
      out.dataset.rendered = text;
      const rate = state.gh.rate;
      $('renderNote').textContent = rate ? `${rate.remaining} renders left this hour` : '';
    } catch (e) {
      if (seq !== renderSeq) return;
      $('renderNote').textContent = '';
      status(`GitHub could not render it: ${e.message}. Showing meditor's rendering.`, 'warn');
      setRenderer(isDeckDoc() ? 'jimbeamer' : 'local');
      $('renderer').value = renderer();
      renderPreview(true);
    }
    return;
  }
  $('renderNote').textContent = '';
  let html;
  try {
    html = by === 'jimbeamer' ? renderDeck(text, { resolveImage, resolveLink }) : renderMarkdown(text, { resolveImage, resolveLink });
  } catch (e) {
    // a renderer bug must not leave a stale preview looking current
    status(`meditor could not render this: ${e.message}`, 'warn');
    return;
  }
  out.innerHTML = html;
  out.dataset.rendered = text;
  for (const box of out.querySelectorAll('input.task-list-item-checkbox[data-line]')) box.disabled = false;
  for (const img of out.querySelectorAll('img')) img.addEventListener('error', () => img.classList.add('missing'), { once: true });
  fixRelative(out);
  sync.previewBlocks = null;
  if (by === 'jimbeamer') sizeSlides(out);
}

// The sizes a deck asks for (an image's width, a column's) come as data-jb-width / -height
// (CSS lengths, checked again here): the page's CSP allows no style attributes in HTML.
const CSS_LENGTH = /^\d+(?:\.\d+)?(?:%|cqw|em)$/;

/**
 * Size a deck's or a document's images and columns; count a deck's slides, and mark those their
 * content overflows.
 */
function sizeSlides(root) {
  for (const el of root.querySelectorAll('[data-jb-width], [data-jb-height]')) {
    const w = el.dataset.jbWidth;
    const h = el.dataset.jbHeight;
    if (w && CSS_LENGTH.test(w)) {
      if (el.classList.contains('jb-column')) el.style.flex = `0 1 ${w}`;
      else el.style.width = w;
    }
    if (h && CSS_LENGTH.test(h)) {
      el.style.height = h;
      if (!w) el.style.width = 'auto';
    }
  }
  const paper = root.querySelector('.jb-paper');
  if (paper) $('renderNote').textContent = 'document';
  const deck = root.querySelector('.jb-deck');
  const frames = root.querySelectorAll('.jb-frame');
  if (!paper) $('renderNote').textContent = `${frames.length} slide${frames.length === 1 ? '' : 's'}`;
  const ratio = Number(deck?.dataset.jbRatio) || 4 / 3;
  const mark = () => {
    for (const f of frames) f.classList.toggle('jb-overflow', f.offsetHeight > f.offsetWidth / ratio + 2);
  };
  requestAnimationFrame(mark);
  // images change the height when they arrive
  for (const img of root.querySelectorAll('.jb-frame img')) if (!img.complete) img.addEventListener('load', mark, { once: true });
}

/** Raw HTML in the document, and GitHub's renderer, leave relative links and images as written. */
function fixRelative(root) {
  for (const a of root.querySelectorAll('a[href]')) {
    let href = a.getAttribute('href');
    if (!/^[a-z][a-z0-9+.-]*:|^\/\/|^#/i.test(href)) {
      href = resolveLink(href);
      a.setAttribute('href', href);
    }
    if (isExternalLink(href)) {
      // never navigate the editor away (or hand the new page a handle on it)
      a.target = '_blank';
      a.rel = 'noopener noreferrer nofollow';
    }
  }
  for (const img of root.querySelectorAll('img[src]')) {
    const s = img.getAttribute('src');
    if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(s)) continue;
    const r = resolveImage(s);
    img.setAttribute('src', r.src);
    if (r.path) img.dataset.path = r.path;
  }
  loadPrivateImages(root);
}

function loadPrivateImages(root) {
  const loc = state.loc;
  if (!loc) return;
  for (const img of root.querySelectorAll('img[data-path]')) {
    const key = `${loc.owner}/${loc.name}@${loc.ref}:${img.dataset.path}`;
    if (state.images.has(key)) {
      img.src = state.images.get(key);
      continue;
    }
    state.images.set(key, PIXEL); // one request per image, however often we re-render
    state.gh.getRaw(loc.owner, loc.name, img.dataset.path, loc.ref).then((blob) => {
      const url = URL.createObjectURL(blob);
      state.images.set(key, url);
      for (const i of $('preview').querySelectorAll('img[data-path]')) {
        if (i.dataset.path === img.dataset.path) i.src = url;
      }
    }).catch(() => {
      img.classList.add('missing');
      state.images.delete(key);
    });
  }
}
