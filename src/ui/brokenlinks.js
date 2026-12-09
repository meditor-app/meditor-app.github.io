// The links and images of a Markdown document that lead nowhere, counted in the status bar.

import { brokenLinks, headingAnchors } from '../linkassist.js';
import { jimbeamerLoaded, loadJimbeamer } from '../renderjob.js';
import { $, state, phone, status } from './context.js';
import { isMdDoc, isDeckDoc, src, docId } from './document.js';
import { updateStats } from './editor.js';
import { measureLines } from './scrollsync.js';
import { setView } from './view.js';

// ---------------------------------------------------------------- broken links
//
// The relative links and images of a Markdown document that lead to no file of the branch,
// and the '#anchors' to no heading of it, are counted in the status bar (linkassist.js); a
// click there goes to the next one. Checked a moment after typing stops, not at every key.

export const linkCheck = { timer: 0, doc: null, headings: null, broken: [] };

export function scheduleLinkCheck() {
  clearTimeout(linkCheck.timer);
  if (!isMdDoc()) {
    linkCheck.doc = null;
    linkCheck.broken = [];
    showBrokenLinks();
    return;
  }
  linkCheck.timer = setTimeout(runLinkCheck, src().value.length > 200000 ? 2500 : 700);
}

function runLinkCheck() {
  clearTimeout(linkCheck.timer);
  if (!isMdDoc()) return;
  // (a deck's anchors are its frames' labels, which jimbeamer reads: it is loaded first)
  const jb = isDeckDoc() ? jimbeamerLoaded() : null;
  if (isDeckDoc() && !jb) {
    loadJimbeamer().then(runLinkCheck, () => {});
    return;
  }
  const text = src().value;
  const loc = state.loc;
  // only a whole tree tells that a file is not there
  const entries = loc && state.tree && state.tree.ref === loc.ref && !state.tree.truncated ? state.tree.entries : null;
  try {
    const labels = jb ? jb.deckLabels(text) : null;
    linkCheck.broken = brokenLinks(text, loc?.path ?? null, entries, { known: new Set(state.pending.keys()), labels });
    // (in a deck, the frames' labels are the anchors)
    linkCheck.headings = labels ? [...labels].map((slug) => ({ slug, text: slug, level: 1, line: 0 })) : headingAnchors(text);
    linkCheck.doc = docId();
  } catch {
    linkCheck.broken = [];
    linkCheck.doc = null;
  }
  showBrokenLinks();
  // the tree may still be on its way
  if (loc && !state.tree) linkCheck.timer = setTimeout(runLinkCheck, 3000);
}

function showBrokenLinks() {
  const b = $('brokenLinks');
  const list = linkCheck.broken;
  b.hidden = !list.length;
  if (!list.length) return;
  const n = list.length;
  b.textContent = `${n} broken link${n > 1 ? 's' : ''}`;
  const shown = list.slice(0, 8).map((l) => `line ${l.line + 1}: ${l.url}`).join('\n');
  b.title = `Links and images that lead to no file of this branch, or to no heading of this file; click to go to the next.\n${shown}${n > 8 ? '\n…' : ''}`;
}

/** Selects the next broken link after the caret (from the top after the last one). */
export function nextBrokenLink() {
  const list = linkCheck.broken;
  if (!list.length) return;
  const ta = src();
  const text = ta.value;
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  // the URL on its line (the line's start if it is written otherwise there)
  const where = (l) => {
    const from = starts[l.line] ?? 0;
    const end = l.line + 1 < starts.length ? starts[l.line + 1] - 1 : text.length;
    const p = text.slice(from, end).indexOf(l.url);
    return p < 0 ? { start: from, end: from } : { start: from + p, end: from + p + l.url.length };
  };
  const at = list.map((l) => ({ l, ...where(l) })).sort((x, y) => x.start - y.start);
  const c = ta.selectionStart;
  // after the caret, or at it unless it is the one already selected
  const hit = at.find((x) => x.start > c || (x.start === c && ta.selectionEnd === c)) || at[0];
  const pick = hit.l;
  if (state.view === 'preview') setView(phone.matches ? 'edit' : 'split');
  ta.focus();
  ta.setSelectionRange(hit.start, hit.end);
  const top = measureLines()[pick.line] ?? 0;
  if (top < ta.scrollTop + 4 || top > ta.scrollTop + ta.clientHeight - 30) ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
  updateStats();
  const k = at.indexOf(hit) + 1;
  status(`Broken link ${k} of ${list.length}, line ${pick.line + 1}: ${pick.why === 'anchor' ? `no heading here has the anchor of “${pick.url}”` : `no file “${pick.url}” in this branch`}.`, 'warn');
}
