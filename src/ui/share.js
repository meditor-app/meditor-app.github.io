// Share: a link to the open file, in meditor or on github.com (src/sharelink.js builds them),
// copied, or handed to the system's share sheet on a phone or tablet.

import { escapeHtml } from '../markdown.js';
import { basename } from '../links.js';
import { outline } from '../quickopen.js';
import { shareMenu, headingAt } from '../sharelink.js';
import { $, state, toast } from './context.js';
import { isMdDoc, isDeckDoc, src } from './document.js';
import { openMenu } from './menus.js';

// a finger, not a mouse: the share sheet rather than the clipboard
const coarse = matchMedia('(pointer: coarse)');

/** Shown with the file's GitHub link: only a file that is on GitHub has a link to share. */
export function showShare() {
  $('share').hidden = !state.loc || state.doc.isNew;
}

/** The 0-based line the caret is on. */
function caretLine() {
  const ta = src();
  const t = ta.value;
  let n = 0;
  for (let i = t.indexOf('\n'); i >= 0 && i < ta.selectionStart; i = t.indexOf('\n', i + 1)) n++;
  return n;
}

export function onShareClick(e) {
  const loc = state.loc;
  if (!loc) return;
  const markdown = isMdDoc();
  const line = caretLine();
  const heading = markdown && !isDeckDoc() ? headingAt(outline(src().value), line) : null;
  const base = location.origin + location.pathname;
  const { items, note } = shareMenu({ base, loc, repo: state.repo, line, heading, markdown });
  const entries = items.map((it) => ({
    label: it.label,
    title: note ? `${it.title}. ${note}` : it.title,
    run: () => share(it.url, basename(loc.path)),
  }));
  if (note) entries.push({ note });
  openMenu($('share'), entries, e.detail === 0);
}

async function share(url, title) {
  if (coarse.matches && navigator.share) {
    try {
      await navigator.share({ title, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // cancelled: nothing to do
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied.', 2500);
  } catch {
    // no clipboard (not allowed here): the link, to copy by hand
    toast(`Could not copy the link: <a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a>`, 10000);
  }
}
