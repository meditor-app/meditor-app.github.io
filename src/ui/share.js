// Share: a link to the open file, in meditor or on github.com (src/sharelink.js builds them),
// or a link with its text in it (src/sharetext.js; any document has one: the scratchpad, a
// file on this computer, a new file, a draft), copied, or handed to the system's share sheet
// on a phone or tablet.

import { escapeHtml } from '../markdown.js';
import { suggestedName } from '../localfile.js';
import { outline } from '../quickopen.js';
import { shareMenu, headingAt } from '../sharelink.js';
import { textLink, linkSize } from '../sharetext.js';
import { $, state, toast } from './context.js';
import { active, isMdDoc, isDeckDoc, local, src } from './document.js';
import { openMenu, closeMenu, menuFor } from './menus.js';

// a finger, not a mouse: the share sheet rather than the clipboard
const coarse = matchMedia('(pointer: coarse)');

/** Shown for any document (one on GitHub has links to it; any, a link with its text). */
export function showShare() {
  $('share').hidden = active.kind === 'blank';
}

/** The 0-based line the caret is on. */
function caretLine() {
  const ta = src();
  const t = ta.value;
  let n = 0;
  for (let i = t.indexOf('\n'); i >= 0 && i < ta.selectionStart; i = t.indexOf('\n', i + 1)) n++;
  return n;
}

export async function onShareClick(e) {
  if (menuFor === $('share') && !$('menu').hidden) {
    closeMenu();
    return;
  }
  const loc = state.loc;
  const markdown = isMdDoc();
  const line = caretLine();
  const heading = loc && markdown && !isDeckDoc() ? headingAt(outline(src().value), line) : null;
  const base = location.origin + location.pathname;
  const d = active;
  // (its name, as a download would have it: the scratchpad's, of a deck, is scratchpad.jimd)
  const name = suggestedName({ local: loc ? null : local, path: loc?.path, deck: isDeckDoc() });
  let text = null;
  try {
    text = await textLink(base, { text: src().value, name, from: loc });
  } catch (err) {
    console.warn(err); // (no CompressionStream: the links alone)
  }
  if (active !== d) return; // (another tab came to the front meanwhile)
  const { items, note } = shareMenu({ base, loc, committed: !state.doc.isNew, repo: state.repo, line, heading, markdown, text });
  if (!items.length) return;
  const entries = items.map((it) => ({
    label: it.label,
    title: note ? `${it.title}. ${note}` : it.title,
    disabled: it.disabled,
    run: () => share(it.url, name, it.text ? text : null),
  }));
  if (note) entries.push({ note });
  openMenu($('share'), entries, e.detail === 0);
}

/** Shares `url` (`text`: textLink's, when it is the link with the text in it). */
async function share(url, title, text = null) {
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
    if (!text) toast('Link copied.', 2500);
    else if (!text.long) toast(`Link copied, with the text in it (${linkSize(text.length)}).`, 4000);
    else toast(`Link copied, with the text in it: ${linkSize(text.length)}, which some chat apps and mail may cut short. Check that it arrives whole, or send the file instead.`, 9000);
  } catch {
    // no clipboard (not allowed here): the link, to copy by hand
    toast(`Could not copy the link: <a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a>`, 10000, { error: true });
  }
}
