// What is done in the rendered page: a click (a task box, a link to a heading), a copy (with
// its maths as TeX), a double-click (to the same place in the source).

import { ID_PREFIX } from '../markdown.js';
import { toggleTask } from '../edit.js';
import { mathMarkdown } from '../mathmd.js';
import { formatFragment } from '../links.js';
import { findWordInLines, findWordInText, wordOrdinal } from '../find.js';
import { $, state, phone } from './context.js';
import { renderer, src } from './document.js';
import { applyEdit, updateStats } from './editor.js';
import { renderPreview } from './preview.js';
import { sync, caretBox, keepCaretInView } from './scrollsync.js';
import { setView } from './view.js';

export function onPreviewClick(e) {
  const box = e.target.closest('input.task-list-item-checkbox[data-line]');
  if (box) {
    e.preventDefault();
    const line = +box.dataset.line;
    const keep = $('previewScroll').scrollTop;
    const ta = src();
    const { selectionStart, selectionEnd } = ta;
    applyEdit({ text: toggleTask(ta.value, line), start: selectionStart, end: selectionEnd });
    // (a long document's page comes back from the render worker a moment later)
    renderPreview(true).then(() => { $('previewScroll').scrollTop = keep; });
    return;
  }
  const a = e.target.closest('a[href]');
  if (!a) return;
  const href = a.getAttribute('href');
  if (href.startsWith('#') && !href.startsWith('#repo=')) {
    e.preventDefault();
    toAnchor(href.slice(1), 'smooth');
  }
}

/** Scrolls the rendered page to the element a link's #fragment names, if there is one. */
export function toAnchor(fragment, behavior = 'auto') {
  // ids in the document all carry the prefix (see ID_PREFIX); links to them may or may not
  let id;
  try { id = decodeURIComponent(fragment); } catch { id = fragment; }
  const bare = id.startsWith(ID_PREFIX) ? id.slice(ID_PREFIX.length) : id;
  const t = $('preview').querySelector(`[id="${CSS.escape(ID_PREFIX + bare)}"]`);
  if (t) t.scrollIntoView({ block: 'start', behavior });
}

// Copying from the rendered page, maths and all: the browser leaves out what is not shown, so
// a formula's TeX (its <annotation>, texmath.js) would not go along. With maths in the
// selection (a formula partly selected counts whole), the copy is made here: the HTML as it
// is, TeX included, which a paste here turns back into $…$ (htmlmd.js); and as text, each
// formula as its Markdown.
export function onPreviewCopy(e) {
  const s = getSelection();
  if (!e.clipboardData || !s.rangeCount || s.isCollapsed) return;
  const r = s.getRangeAt(0).cloneRange();
  const mathAt = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('math');
  const a = mathAt(r.startContainer);
  const b = mathAt(r.endContainer);
  if (a) r.setStartBefore(a);
  if (b) r.setEndAfter(b);
  const box = document.createElement('div');
  box.append(r.cloneContents());
  if (!box.querySelector('math')) return; // the browser's own copy
  // in the element the selection is in (a paragraph, a list, a table), as the browser does
  const outer = r.commonAncestorContainer;
  let html = box.innerHTML;
  if (outer.nodeType === 1 && outer !== $('preview')) {
    const w = outer.cloneNode(false);
    w.append(...box.cloneNode(true).childNodes);
    html = w.outerHTML;
  }
  // the text: as the browser would make it (rendered, so out of sight), the maths as Markdown
  for (const m of box.querySelectorAll('math')) {
    const tex = m.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (tex === undefined) continue;
    const md = mathMarkdown(tex, m.getAttribute('display') === 'block').split('\n');
    m.replaceWith(...md.flatMap((l, k) => (k ? [document.createElement('br'), l] : [l])));
  }
  box.className = 'sr-only';
  document.body.append(box);
  const text = box.innerText;
  box.remove();
  e.clipboardData.setData('text/html', html);
  e.clipboardData.setData('text/plain', text);
  e.preventDefault();
}

// A double-click in the rendered page puts the caret on the same place in the source: in
// the block clicked (its data-line, up to the next block's), on the word clicked if it is
// found there (find.js, findWordInLines), else at the block's start; with GitHub's rendering,
// which has no data-line, the word is looked for in the whole document. The word is selected
// there instead of on the page. A single click still follows links and ticks task boxes, and
// a double-click on a link, a box or a button is theirs. In a LaTeX file's page, a block from a
// file it includes (data-file) opens that file, at its line (data-file-line).
export function onPreviewDblClick(e) {
  if (!(e.target instanceof Element) || e.target.closest('a[href], button, input, select, textarea, summary, label')) return;
  const root = $('preview');
  // GitHub's rendering says nothing of source lines: the word is looked for in the whole
  // document instead, by its place among its occurrences on the page (findWordInText)
  const whole = renderer() === 'github';
  const block = whole ? root : e.target.closest('[data-line]:not(input)');
  if (!block || !root.contains(block)) return;
  // a LaTeX file's block from a file it includes (data-file): that file, at its line
  const file = !whole && block.closest('[data-file]');
  if (file && root.contains(file) && state.loc && /^\d+$/.test(file.dataset.fileLine ?? '')) {
    getSelection().removeAllRanges();
    location.hash = formatFragment({ ...state.loc, path: file.dataset.file, line: +file.dataset.fileLine + 1 });
    return;
  }
  const a = whole ? 0 : +block.dataset.line;
  // the lines up to the next block that is not inside this one (a list item holds its sub-items)
  let b = Infinity;
  if (!whole) {
    for (const el of root.querySelectorAll('[data-line]:not(input)')) {
      const l = +el.dataset.line;
      if (l > a && l < b && !block.contains(el)) b = l;
    }
  }
  // the word double-clicked, and which of its occurrences in the block (or page) it is
  const s = getSelection();
  let word = '';
  let ordinal = 0;
  let wordTop = null;
  if (s.rangeCount && block.contains(s.anchorNode)) {
    const raw = s.toString();
    const w = raw.trim();
    if (w && !/\s/.test(w) && w.length <= 100) {
      word = w;
      const r = s.getRangeAt(0);
      const before = document.createRange();
      before.selectNodeContents(block);
      before.setEnd(r.startContainer, r.startOffset);
      ordinal = wordOrdinal(block.textContent, word, before.toString().length + raw.length - raw.trimStart().length);
      const rect = r.getBoundingClientRect();
      if (rect.height) wordTop = rect.top;
    }
  }
  const ta = src();
  const text = ta.value;
  const hit = !word ? null : whole ? findWordInText(text, word, ordinal) : findWordInLines(text, a, b, word, ordinal);
  if (whole && !hit) return; // nothing to go by
  let start = hit ? hit.start : 0;
  if (!hit) for (let k = 0; k < a && start >= 0; k++) start = text.indexOf('\n', start) + 1 || -1;
  if (start < 0) return;
  const end = hit ? hit.end : start;
  // where the place is on screen now, to bring the source level with it
  const pv = $('previewScroll');
  const y = (wordTop ?? block.getBoundingClientRect().top) - pv.getBoundingClientRect().top;
  // only the page is shown (a phone shows one panel at a time): the source instead
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  s.removeAllRanges();
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(start, end);
  if (state.view === 'split') {
    // the rendered page stays where it is: sync scroll is held off while the source moves
    sync.syncSource = 'preview';
    sync.syncLock = performance.now() + 200;
    const { top, bottom } = caretBox(start);
    const off = Math.min(Math.max(0, y), Math.max(0, ta.clientHeight - (bottom - top) - 8));
    ta.scrollTop = Math.max(0, top - off);
  } else {
    keepCaretInView();
  }
  updateStats();
}
