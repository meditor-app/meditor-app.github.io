// What the commands of the palette (`>` in go to…) do on the page, and whether they can be done
// now: each runs what its button, menu item or key runs (a click on the button, where there is
// one, so that the button's own handler stays the one that acts). The commands themselves,
// their names and keys, are in commands.js.

import { formatTable, addRow, addColumn, removeRow, removeColumn, inTable } from '../table.js';
import { SIZES } from '../typography.js';
import { $, state, phone } from './context.js';
import { renderer, isMdDoc, isTexDoc, sel, tabs, active, blank } from './document.js';
import { goChange, showChange, hasChanges, atChange } from './changes.js';
import { download, exportPage, printPage } from './download.js';
import { fileHistory } from './drafthistory.js';
import { command, applyEdit, undoRedo } from './editor.js';
import { openDiagnostics } from './errors.js';
import { openFind } from './findbar.js';
import { openRepoDialog } from './repos.js';
import { closeDoc, showTab } from './tabs.js';
import { typo, setTypography, stepTypeSize } from './typography.js';
import { present } from './steps.js';
import { setView, equalWidths, unequalWidths } from './view.js';

/** What Ctrl+S does (ui.js gives it: the commit dialog, or the file saved). */
const hooks = { save: () => {} };
export function initPalette({ save }) {
  hooks.save = save;
}

const click = (id) => () => $(id).click();
/** A button that is there to be clicked: not hidden, nor disabled. */
const shown = (id) => () => {
  const b = $(id);
  return !!b && !b.disabled && !b.hidden && !b.closest('[hidden]');
};
const md = () => isMdDoc();
// (a file with a rendered page: Markdown, or LaTeX)
const page = () => isMdDoc() || isTexDoc();
const editable = () => active !== blank;

/** A setting: its checkbox `id`, clicked. */
const setting = (id, available = () => true) => ({ run: click(id), checked: () => $(id).checked, available });

const tableAction = (fn) => ({
  run: () => { const r = fn(sel()); if (r) applyEdit(r); },
  available: () => md() && inTable(sel()) && !!fn(sel()),
});

const renderWith = (r) => ({
  run: () => {
    $('renderer').value = r;
    $('renderer').dispatchEvent(new Event('change'));
  },
  checked: () => renderer() === r,
  available: md,
});

const lineWidth = (n) => ({ run: () => setTypography({ srcMeasure: n }), checked: () => typo.srcMeasure === n });

const fmt = (name) => ({ run: () => command(name), available: () => md() && editable() });

const ACTIONS = {
  'quick.file': { quick: 'file' },
  'quick.heading': { quick: 'heading', available: page },
  'repo.open': { run: openRepoDialog },
  'file.local': { run: click('localFile') },
  'file.new': { run: click('newFile'), available: () => !!state.repo && !$('fileTools').hidden },
  'tab.next': { run: () => { const d = tabs.step(1); if (d) showTab(d); }, available: () => tabs.items.length > 1 },
  'tab.prev': { run: () => { const d = tabs.step(-1); if (d) showTab(d); }, available: () => tabs.items.length > 1 },
  'tab.close': { run: () => closeDoc(tabs.active), available: () => !!tabs.active },
  'link.next': { run: click('brokenLinks'), available: shown('brokenLinks') },
  'change.next': { run: () => goChange(1), available: hasChanges },
  'change.prev': { run: () => goChange(-1), available: hasChanges },
  'change.show': { run: showChange, available: atChange },
  save: { run: () => hooks.save() },
  download: { run: download },
  'export.html': { run: exportPage, available: page },
  'export.print': { run: printPage, available: page },
  share: { run: click('share'), available: shown('share') },
  history: { run: click('historyBtn') },
  'file.history': { run: fileHistory, available: () => !!state.loc && !state.doc?.isNew },
  'drafts.export': { run: click('exportDrafts') },
  'drafts.import': { run: click('importOpen') },
  find: { run: () => openFind(false) },
  replace: { run: () => openFind(true), available: editable },
  undo: { run: () => undoRedo('undo'), available: editable },
  redo: { run: () => undoRedo('redo'), available: editable },
  'fmt.bold': fmt('bold'),
  'fmt.italic': fmt('italic'),
  'fmt.strike': fmt('strike'),
  'fmt.code': fmt('code'),
  'fmt.h1': fmt('h1'),
  'fmt.h2': fmt('h2'),
  'fmt.h3': fmt('h3'),
  'fmt.ul': fmt('ul'),
  'fmt.ol': fmt('ol'),
  'fmt.task': fmt('task'),
  'fmt.quote': fmt('quote'),
  'fmt.link': fmt('link'),
  'fmt.image': fmt('image'),
  'fmt.codeblock': fmt('codeblock'),
  'fmt.table': fmt('table'),
  'fmt.rule': fmt('rule'),
  'table.format': tableAction(formatTable),
  'table.addRow': tableAction(addRow),
  'table.addColumn': tableAction(addColumn),
  'table.removeRow': tableAction(removeRow),
  'table.removeColumn': tableAction(removeColumn),
  'view.edit': { run: () => setView('edit'), checked: () => state.view === 'edit', available: page },
  'view.split': { run: () => setView('split'), checked: () => state.view === 'split', available: () => page() && !phone.matches },
  'view.preview': { run: () => setView('preview'), checked: () => state.view === 'preview', available: page },
  present: { run: present, available: shown('present') },
  'view.equal': { run: equalWidths, available: () => page() && unequalWidths() },
  files: { run: click('toggleFiles'), checked: () => !$('workspace').classList.contains('nofiles') },
  theme: { run: click('theme') },
  'render.local': renderWith('local'),
  'render.github': renderWith('github'),
  'render.jimbeamer': renderWith('jimbeamer'),
  'set.highlight': setting('highlight'),
  'set.substitute': setting('substitute'),
  'set.lineNumbers': setting('lineNumbers'),
  'set.changeMarks': setting('changeMarks'),
  'set.vim': setting('vim'),
  'set.syncScroll': setting('syncScroll', md),
  'set.overlays': setting('overlays', () => !$('overlaysBox').hidden),
  'text.larger': { run: () => stepTypeSize(1), available: () => typo.srcSize !== SIZES.at(-1) },
  'text.smaller': { run: () => stepTypeSize(-1), available: () => typo.srcSize !== SIZES[0] },
  'set.proportional': { run: () => setTypography({ srcFont: typo.srcFont === 'sans' ? 'mono' : 'sans' }), checked: () => typo.srcFont === 'sans' },
  'width.0': lineWidth(0),
  'width.100': lineWidth(100),
  'width.80': lineWidth(80),
  'width.72': lineWidth(72),
  account: { run: click('account') },
  install: { run: click('install'), available: shown('install') },
  diagnostics: { run: openDiagnostics },
  shortcuts: { quick: 'shortcut' },
};

/**
 * What command `id` does here: {run} (or {quick: mode}, a mode of go to… itself), `available()`
 * whether it can be done now, `checked()` for a setting (or one of a choice) whether it is on.
 * Null for a key with no command (commands.js `info`).
 */
export function actionOf(id) {
  const a = ACTIONS[id];
  if (!a) return null;
  return { available: () => true, ...a };
}
