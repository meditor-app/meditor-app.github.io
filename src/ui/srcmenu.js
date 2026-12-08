// The panels' settings, in menus: the source's (colours, autocorrect, line numbers, vim) under
// its gear, #srcSettings, and the rendered panel's (sync scroll, and a deck's step overlays)
// under its own, #viewSettings. Their checkboxes are in the headers still, never shown
// (app.css): each item clicks one, so its own handler (and its state, which the tick shows)
// stays the one source of truth. On a phone, the source panel's header has no room for find,
// draft history and the gear beside the document's name either: app.css hides them there and
// shows #srcMore, whose menu has find, history and the settings.

import { $ } from './context.js';
import { openMenu } from './menus.js';

/** A setting: the checkbox `id`, named, with a line that says what it does; its label's title. */
function setting(id, label, hint) {
  const box = $(id);
  return { label, hint, title: box.closest('label')?.title, checked: () => box.checked, run: () => box.click() };
}

const sourceSettings = () => [
  setting('highlight', 'colours', 'syntax colours in the source'),
  setting('substitute', 'autocorrect', 'let the system replace quotes, dashes and words'),
  setting('lineNumbers', 'line numbers', 'a number beside each line; a click selects it'),
  setting('vim', 'vim keys', 'vim’s normal, insert and visual modes'),
];

export function onSrcSettingsClick(e) {
  openMenu($('srcSettings'), sourceSettings(), e.detail === 0);
}

export function onViewSettingsClick(e) {
  openMenu($('viewSettings'), [
    ...$('overlaysBox').hidden ? [] : [setting('overlays', 'step overlays', 'a deck’s frames one slide at a time')],
    setting('syncScroll', 'sync scroll', 'keep the two panels at the same place'),
  ], e.detail === 0);
}

export function onSrcMoreClick(e) {
  openMenu($('srcMore'), [
    { label: 'find and replace', title: $('findOpen').title, run: () => $('findOpen').click() },
    { label: 'draft history', title: $('historyBtn').title, run: () => $('historyBtn').click() },
    { separator: true },
    ...sourceSettings(),
  ], e.detail === 0);
}
