// On a phone, the source panel's header has no room for find, draft history and the
// settings beside the document's name: app.css hides them there and shows #srcMore, whose
// menu has them. Each item clicks the control it stands for, so their own handlers (and the
// checkboxes' state, which the ticks show) stay the one source of truth.

import { $ } from './context.js';
import { openMenu } from './menus.js';

/** A setting: the checkbox `id`, named and explained as its label in the header is. */
function setting(id, label) {
  const box = $(id);
  return { label, title: box.closest('label')?.title, checked: () => box.checked, run: () => box.click() };
}

export function onSrcMoreClick(e) {
  openMenu($('srcMore'), [
    { label: 'find and replace', title: $('findOpen').title, run: () => $('findOpen').click() },
    { label: 'draft history', title: $('historyBtn').title, run: () => $('historyBtn').click() },
    { separator: true },
    setting('highlight', 'colours'),
    setting('substitute', 'autocorrect'),
    setting('lineNumbers', 'line numbers'),
    setting('vim', 'vim keys'),
  ], e.detail === 0);
}
