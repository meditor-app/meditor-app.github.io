// A text shared with a link (src/sharetext.js: the share menu's "link with this text"),
// opened: in a tab of its own, never over anything open. It is a local file's tab
// (localfiles.js) with no file: its record says it was shared (and from which repository's
// file, if any), and all its text is unsaved, a draft, so it is there after a reload and
// closing it asks first. "save as…" makes it a file on this computer; "download" downloads
// it; the repository's file it came from, if any, is offered to open beside it (to compare,
// or to commit by hand), never opened by itself. The text is rendered as any other document
// is: through the sanitizing renderers, as the untrusted text it is.
//
// The address loses the text as soon as it is read (#local=<id> names the tab instead), so
// that reloading does not open it again; the same text, with the same name, opened again
// puts its tab in front.

import { escapeHtml } from '../markdown.js';
import { PLAIN_FORMAT } from '../github.js';
import { formatFragment } from '../links.js';
import { decodeText } from '../sharetext.js';
import { drafts, toast, busy } from './context.js';
import { active, tabs, newDoc, local, setLocal } from './document.js';
import { download } from './download.js';
import { setText } from './editor.js';
import { saveDraftNow } from './keepdrafts.js';
import { fillLocalTab, keepLocalTab, loadLocalTab, localTabDraft, newLocalId, hasSavePicker, saveAs } from './localfiles.js';
import { go, focusScratch, showBanner } from './navigation.js';
import { activateDoc, renderTabs } from './tabs.js';

/** The address of what is open (the shared text's, once it is). */
function addressOf(d) {
  if (d.kind === 'repo') return formatFragment(d.loc);
  if (d.kind === 'local') return `#local=${d.localId}`;
  return location.pathname + location.search;
}

/** The tab that holds `text` as `name` already, if any. */
function openAlready(name, text) {
  return tabs.items.find((d) => d.kind === 'local' && (d.local?.name ?? d.localName) === name
    && (d.ta && d.loaded ? d.ta.value : localTabDraft(d)?.text) === text) ?? null;
}

/**
 * Opens the text a link holds (`want`: sharetext.js parseTextFragment's), from the router: in a
 * tab of its own, or the tab that has it already; or says what is wrong with it.
 */
export async function openShared(want) {
  let text;
  try {
    text = await busy('Reading the shared text', () => decodeText(want.data));
  } catch (e) {
    history.replaceState(null, '', addressOf(active));
    if (active.kind === 'blank') focusScratch();
    toast(`Could not open the shared text. ${escapeHtml(e.message)}`, 12000, { error: true });
    return;
  }
  const open = openAlready(want.name, text);
  if (open) {
    history.replaceState(null, '', `#local=${open.localId}`);
    if (open.loaded) activateDoc(open);
    else await loadLocalTab(open);
    return;
  }
  const id = newLocalId();
  const d = tabs.add(newDoc({ kind: 'local', localId: id }));
  activateDoc(d, { show: false });
  history.replaceState(null, '', `#local=${id}`);
  setLocal({
    id, name: want.name, handle: null, format: PLAIN_FORMAT,
    known: { lastModified: 0, text: '' }, // (no file: all of the text is unsaved)
    shared: { from: want.from, at: Date.now() },
  });
  fillLocalTab(d);
  setText(text);
  drafts.edit();
  saveDraftNow();
  keepLocalTab(d);
  renderTabs();
  showSharedBanner();
}

/** The banner of a shared text's tab (in front): where it came from, and how to keep it. */
export function showSharedBanner() {
  const from = local?.shared?.from;
  const actions = [];
  if (hasSavePicker()) actions.push(['save as…', () => saveAs(), 'primary']);
  actions.push(['download', () => download()]);
  if (from) actions.push([`open it in ${from.owner}/${from.name}`, () => go(from)]);
  showBanner(from ? `Shared with a link, from ${from.owner}/${from.name} @ ${from.ref}: ${from.path}. It is kept in this browser only.`
    : 'Shared with a link. It is kept in this browser only.', actions, 'shared');
}
