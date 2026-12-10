// The panels' settings, in menus: the source's (colours, autocorrect, line numbers, vim, and its
// typography: the text's size, a proportional font, a line width) under its gear, #srcSettings,
// and the rendered panel's (sync scroll, and a deck's step overlays) under its own,
// #viewSettings. Their checkboxes are in the headers still, never shown (app.css): each item
// clicks one, so its own handler (and its state, which the tick shows) stays the one source
// of truth (the typography has no checkbox: src/ui/typography.js keeps it). On a phone, the source panel's header has no room for find,
// draft history and the gear beside the document's name either: app.css hides them there and
// shows #srcMore, whose menu has find, history and the settings.

import { SIZES, MEASURES } from '../typography.js';
import { $, state } from './context.js';
import { fileHistory } from './drafthistory.js';
import { openMenu } from './menus.js';
import { typo, setTypography } from './typography.js';

/** A setting: the checkbox `id`, named, with a line that says what it does; its label's title. */
function setting(id, label, hint) {
  const box = $(id);
  return { label, hint, title: box.closest('label')?.title, checked: () => box.checked, run: () => box.click() };
}

const sourceSettings = () => [
  setting('highlight', 'colours', 'syntax colours in the source'),
  setting('substitute', 'autocorrect', 'let the system replace quotes, dashes and words'),
  setting('lineNumbers', 'line numbers', 'a number beside each line; a click selects it'),
  setting('changeMarks', 'change marks', 'the lines changed since the file was opened, saved or committed; a click shows the old text'),
  setting('vim', 'vim keys', 'vim’s normal, insert and visual modes'),
  { separator: true },
  ...typographySettings(),
];

/** The source's typography (src/ui/typography.js): its size, font and line width. */
const typographySettings = () => [
  {
    label: 'text size',
    title: 'the size of the source’s text, in pixels',
    choices: SIZES.map((n) => ({ label: String(n), ariaLabel: `${n} pixels`, checked: () => typo.srcSize === n, run: () => setTypography({ srcSize: n }) })),
  },
  {
    label: 'proportional font',
    hint: 'the source in the page’s font, not a monospaced one',
    checked: () => typo.srcFont === 'sans',
    run: () => setTypography({ srcFont: typo.srcFont === 'sans' ? 'mono' : 'sans' }),
  },
  {
    label: 'line width',
    title: 'the longest a line of the source gets, in characters, before it wraps (the rendered page keeps GitHub’s width)',
    choices: MEASURES.map((n) => ({
      label: n ? String(n) : 'full', ariaLabel: n ? `${n} characters` : 'the panel’s width', checked: () => typo.srcMeasure === n, run: () => setTypography({ srcMeasure: n }),
    })),
  },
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
    ...state.loc && !state.doc?.isNew ? [{ label: 'file history', title: $('fileHistOpen').title, run: fileHistory }] : [],
    { separator: true },
    ...sourceSettings(),
  ], e.detail === 0);
}
